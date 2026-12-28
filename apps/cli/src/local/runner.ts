import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { CliError, EXIT } from "../errors.js";
import { invocation, parseLine } from "./adapters.js";
import { commitAll, git, headCommit } from "./git.js";
import { killTree, stream } from "./process.js";
import { isFinished, type Task, type TaskStore } from "./store.js";

/** Set in the environment of delegated agents; hello-orca refuses to delegate from there. */
export const DEPTH_VARIABLE = "HELLO_ORCA_DEPTH";

export function assertMayDelegate(env: NodeJS.ProcessEnv): void {
  if (Number(env[DEPTH_VARIABLE] ?? "0") >= 1) {
    throw new CliError("This agent was itself delegated by hello-orca and may not delegate further. Report back instead.");
  }
}

/** Longest result of a predecessor that is put into a prompt. */
const DEPENDENCY_RESULT_MAX = 20_000;

export function buildPrompt(task: Task, dependencies: readonly Task[]): string {
  const parts = [`You are "${task.member.name}" in a team of agents. Your role: ${task.member.role}`, task.instruction];
  for (const dependency of dependencies) {
    const where = dependency.branch === undefined ? "" : ` Its changes are already in your working directory (compare with \`git diff ${dependency.base ?? "HEAD~1"}\`).`;
    parts.push(`Result of the earlier task "${dependency.title}" by ${dependency.member.name}.${where}\n<result>\n${(dependency.result ?? "").slice(0, DEPENDENCY_RESULT_MAX)}\n</result>`);
  }
  parts.push(
    task.member.access === "read"
      ? "You cannot change files. Answer with your findings."
      : "Work only inside the current directory. Do not commit or push: hello-orca commits your changes. End with a short report of what you changed and how you checked it.",
  );
  return parts.join("\n\n");
}

/**
 * The directory a task works in. A task that may change files gets its own worktree and branch; a task that builds on
 * others sees their commits; any other reads the repository as it is, with its uncommitted changes.
 */
async function prepareWorkdir(store: TaskStore, task: Task, dependencies: readonly Task[]): Promise<Pick<Task, "workdir" | "branch" | "base">> {
  const heads = [...new Set(dependencies.map((dependency) => dependency.head).filter((head) => head !== undefined))];
  const writes = task.member.access !== "read";
  if (!writes && heads.length === 0) {
    return { workdir: store.root };
  }
  const workdir = store.worktreePath(task.id);
  await mkdir(dirname(workdir), { recursive: true });
  // An earlier round whose worktree was cleaned up: the same path again (sessions belong to it), the same commits.
  if (task.base !== undefined) {
    await git(store.root, "worktree", "prune");
    await git(store.root, "worktree", "add", ...(task.branch === undefined ? ["--detach", workdir, task.base] : [workdir, task.branch]));
    return { workdir, base: task.base, ...(task.branch === undefined ? {} : { branch: task.branch }) };
  }
  const start = heads[0] ?? (await headCommit(store.root));
  const branch = `hello-orca/task-${String(task.id)}`;
  // `-B`: a branch of this name can only be left over from a deleted state folder.
  await git(store.root, "worktree", "add", ...(writes ? ["-B", branch] : ["--detach"]), workdir, start);
  for (const head of heads.slice(1)) {
    await git(workdir, "merge", "--no-edit", head);
  }
  return { workdir, base: await headCommit(workdir), ...(writes ? { branch } : {}) };
}

export interface RunOptions {
  /** Feedback for a further round in the same session and worktree. */
  readonly followUp?: string;
}

/** Stoppers of the CLIs this process is running, so that ending hello-orca ends them too. */
const running = new Set<() => void>();

export function stopRunningOnSignal(): void {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      for (const stop of running) {
        stop();
      }
      process.exit(EXIT.failed);
    });
  }
}

/** How often a running task looks whether it was cancelled. */
const CANCEL_POLL_MS = 500;

/** Executes a task in this process and returns it finished. Never throws for a failed task. */
export async function runTask(store: TaskStore, id: number, options: RunOptions = {}): Promise<Task> {
  let task: Task = await store.get(id);
  if (task.status === "cancelled") {
    return task;
  }
  task = { ...task, status: "running", pid: process.pid };
  delete task.result;
  delete task.error;
  delete task.endedAt;
  await store.save(task);
  let stopChild: (() => void) | undefined;
  const stop = (): void => stopChild?.();
  running.add(stop);
  // `cancel` runs in another process and only writes the task file.
  const cancelPoll = setInterval(() => {
    void store
      .get(id)
      .then((latest) => {
        if (latest.status === "cancelled") {
          stop();
        }
      })
      .catch(() => undefined);
  }, CANCEL_POLL_MS);
  try {
    const dependencies = await Promise.all(task.dependsOn.map((other) => store.get(other)));
    const broken = dependencies.find((dependency) => dependency.status !== "done");
    if (broken !== undefined) {
      throw new Error(`Task ${String(broken.id)}, which this one depends on, is ${broken.status}.`);
    }
    if (options.followUp !== undefined && task.sessionId === undefined) {
      throw new Error("This task has no session to continue; delegate a new task.");
    }
    if (task.workdir === undefined || (await stat(task.workdir).catch(() => undefined)) === undefined) {
      task = { ...task, ...(await prepareWorkdir(store, task, dependencies)) };
      await store.save(task);
    }
    const workdir = task.workdir ?? store.root;
    const { command, args } = invocation(task.member, options.followUp === undefined ? undefined : task.sessionId);
    const prompt = options.followUp ?? buildPrompt(task, dependencies);
    await store.log(id, `--- ${new Date().toISOString()} ${task.member.name} (${task.member.cli}) ---`);
    let result: string | undefined;
    let failure: string | undefined;
    let sessionId = task.sessionId;
    let writes: Promise<void> = Promise.resolve();
    const outcome = await stream({
      command,
      args,
      cwd: workdir,
      env: { ...process.env, [DEPTH_VARIABLE]: "1" },
      input: prompt,
      timeoutMs: task.timeoutMinutes * 60_000,
      onStart: (child) => {
        const { pid } = child;
        stopChild = pid === undefined ? undefined : () => { killTree(pid); };
      },
      onLine: (line) => {
        const parsed = parseLine(task.member.cli, line);
        sessionId = parsed.sessionId ?? sessionId;
        result = parsed.result ?? result;
        failure = parsed.error ?? failure;
        const { log } = parsed;
        if (log !== undefined) {
          writes = writes.then(() => store.log(id, log));
        }
      },
    });
    await writes;
    task = { ...task, ...(sessionId === undefined ? {} : { sessionId }) };
    if (outcome.timedOut) {
      throw new Error(`Time limit of ${String(task.timeoutMinutes)} minutes reached.`);
    }
    if (failure !== undefined || outcome.code !== 0 || result === undefined) {
      throw new Error(failure ?? `${command} exited with code ${String(outcome.code)} without a result. ${outcome.stderrTail}`.trim());
    }
    if (task.branch !== undefined) {
      await commitAll(workdir, `hello-orca task ${String(id)}: ${task.title}`);
    }
    const head = task.branch !== undefined ? await headCommit(workdir) : dependencies.map((dependency) => dependency.head).find((value) => value !== undefined);
    task = { ...task, status: "done", result, ...(head === undefined ? {} : { head }) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await store.log(id, `ERROR ${message}`);
    task = { ...task, status: "failed", error: message };
  } finally {
    clearInterval(cancelPoll);
    running.delete(stop);
  }
  task = { ...task, endedAt: new Date().toISOString() };
  // A cancel that arrived meanwhile wins.
  if ((await store.get(id)).status === "cancelled") {
    return store.get(id);
  }
  await store.save(task);
  return task;
}

export async function cancelTask(store: TaskStore, id: number): Promise<Task> {
  const task = await store.get(id);
  if (isFinished(task)) {
    return task;
  }
  const cancelled: Task = { ...task, status: "cancelled", endedAt: new Date().toISOString() };
  await store.save(cancelled);
  return cancelled;
}
