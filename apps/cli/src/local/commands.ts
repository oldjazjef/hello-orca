import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Flags } from "../args.js";
import { CliError, EXIT } from "../errors.js";
import { emit, sleep, type Io } from "../io.js";
import { assembleTeam, loadConfig, memberOf, Provider, saveConfig, type TeamConfig } from "./config.js";
import { excludeStateDir, findRoot, git, headCommit } from "./git.js";
import { GUIDE, SKILL } from "./guide.js";
import { createPlanTasks, extractPlan, orderPlan, Plan, plannerInstruction } from "./plan.js";
import { capture } from "./process.js";
import { assertMayDelegate, cancelTask, stopRunningOnSignal } from "./runner.js";
import { schedule } from "./schedule.js";
import { isFinished, type Task, TaskStore } from "./store.js";

interface Context {
  readonly io: Io;
  readonly flags: Flags;
  readonly store: TaskStore;
}

async function installedClis(cwd: string): Promise<Provider[]> {
  const found = await Promise.all(Provider.options.map(async (cli) => ((await capture(cli, ["--version"], cwd)).code === 0 ? cli : undefined)));
  return found.filter((cli) => cli !== undefined);
}

function describe(task: Task): string {
  const branch = task.branch === undefined ? "" : `  ${task.branch}`;
  const after = task.dependsOn.length === 0 ? "" : `  after ${task.dependsOn.join(",")}`;
  return `#${String(task.id)}  ${task.status.padEnd(9)}  ${task.member.name.padEnd(10)}  ${task.title}${after}${branch}`;
}

function report(task: Task): string {
  const body = task.status === "done" ? (task.result ?? "") : task.status === "failed" ? (task.error ?? "") : "";
  return body === "" ? describe(task) : `${describe(task)}\n\n${body}`;
}

function exitFor(tasks: readonly Task[]): number {
  return tasks.every((task) => task.status === "done") ? EXIT.ok : EXIT.failed;
}

function number(value: string | undefined, what: string): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new CliError(`${what} expects a task number.`);
  }
  return Number(value);
}

/**
 * The text of a task: the arguments, the file of `--file`, or stdin for `-`. Longer texts belong in a file: Windows'
 * `.cmd` shims cut arguments at the first line break and change quotes and `%NAME%`.
 */
async function textArgument(words: readonly string[], what: string, file: string | undefined): Promise<string> {
  let text = words.join(" ");
  if (file !== undefined) {
    if (text !== "") {
      throw new CliError(`${what} comes either from --file or from the arguments, not both.`);
    }
    text = await readFile(resolve(file), "utf8").catch(() => {
      throw new CliError(`Cannot read ${file}.`);
    });
  }
  if (text === "-") {
    process.stdin.setEncoding("utf8");
    text = "";
    for await (const chunk of process.stdin) {
      text += String(chunk);
    }
  }
  if (text.trim() === "") {
    throw new CliError(`${what} is missing.`);
  }
  return text.trim();
}

/** Starts a detached hello-orca process that runs the tasks and survives this one. */
function startInBackground(store: TaskStore, ids: readonly number[], maxParallel: number, followUp: string | undefined): void {
  const entry = fileURLToPath(new URL("../index.js", import.meta.url));
  const child = spawn(process.execPath, [entry, "_run", String(maxParallel), ids.join(","), ...(followUp === undefined ? [] : ["--", followUp])], {
    cwd: store.root,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

/** Runs tasks here, or in the background with `--background`. */
async function execute(context: Context, config: TeamConfig, ids: readonly number[], followUp?: string): Promise<number> {
  const { io, flags, store } = context;
  if (flags.background) {
    if (followUp !== undefined) {
      // Before the runner starts: `wait` must not take the previous round for the answer to this one.
      for (const id of ids) {
        const task: Task = { ...(await store.get(id)), status: "queued" };
        delete task.pid;
        delete task.result;
        delete task.error;
        await store.save(task);
      }
    }
    startInBackground(store, ids, config.maxParallel, followUp);
    emit(io, { tasks: ids }, () => `Started ${ids.map((id) => `#${String(id)}`).join(", ")}. Follow with: hello-orca wait ${ids.join(" ")}`);
    return EXIT.ok;
  }
  stopRunningOnSignal();
  if (!io.json) {
    io.err(`Running ${ids.map((id) => `#${String(id)}`).join(", ")} …`);
  }
  const tasks = await schedule(store, ids, config.maxParallel, followUp === undefined ? {} : { followUp });
  emit(io, { tasks }, () => tasks.map(report).join("\n\n"));
  return exitFor(tasks);
}

const COMMANDS: Record<string, (context: Context, args: string[]) => Promise<number>> = {
  async init({ io, flags, store }) {
    const available = await installedClis(store.root);
    const config = assembleTeam(available);
    await saveConfig(store.root, config, flags.force);
    await excludeStateDir(store.root);
    emit(io, config, () => `Found: ${available.join(", ")}. Team written to hello-orca.team.json:\n${teamText(config)}\nEdit the file to change members. Agents: run \`hello-orca guide\`.`);
    return EXIT.ok;
  },

  async team({ io, store }) {
    const config = await loadConfig(store.root);
    emit(io, config, () => teamText(config));
    return EXIT.ok;
  },

  async delegate(context, [name, ...words]) {
    assertMayDelegate(process.env);
    const { flags, store } = context;
    const config = await loadConfig(store.root);
    if (name === undefined) {
      throw new CliError('Usage: hello-orca delegate <member> "<task>"');
    }
    const member = memberOf(config.members, name);
    const instruction = await textArgument(words, "The task", flags.file);
    const dependsOn = flags.after === undefined ? [] : flags.after.split(",").map((value) => number(value, "--after"));
    for (const id of dependsOn) {
      await store.get(id);
    }
    await headCommit(store.root);
    await excludeStateDir(store.root);
    const task = await store.create({ member, title: flags.title ?? (instruction.split("\n")[0] ?? "").slice(0, 70), instruction, dependsOn, timeoutMinutes: config.timeoutMinutes });
    return execute(context, config, [task.id]);
  },

  async plan(context, words) {
    assertMayDelegate(process.env);
    const { io, flags, store } = context;
    const config = await loadConfig(store.root);
    const goal = await textArgument(words, "The goal", flags.file);
    await headCommit(store.root);
    await excludeStateDir(store.root);
    const planner = memberOf(config.members, config.planner);
    const instruction = plannerInstruction(goal, config, await installedClis(store.root));
    // The planner only reads, whatever its access in the team is.
    const task = await store.create({ member: { ...planner, access: "read" }, title: `Plan: ${goal.slice(0, 60)}`, instruction, dependsOn: [], timeoutMinutes: config.timeoutMinutes });
    if (!io.json) {
      io.err(`${planner.name} is planning (task #${String(task.id)}) …`);
    }
    stopRunningOnSignal();
    const [finished] = await schedule(store, [task.id], 1);
    if (finished?.status !== "done") {
      throw new CliError(`Planning failed: ${finished?.error ?? "no answer"}`, EXIT.failed);
    }
    const plan = extractPlan(finished.result ?? "");
    orderPlan(plan, config);
    if (flags.out !== undefined) {
      await writeFile(resolve(flags.out), `${JSON.stringify(plan, null, 2)}\n`);
    }
    if (flags.run) {
      return execute(context, config, await createPlanTasks(store, plan, config));
    }
    emit(io, plan, () => `${planText(plan)}${flags.out === undefined ? "\n\nSave it with --out plan.json, or start it at once with --run." : `\n\nSaved. Start it with: hello-orca run ${flags.out}`}`);
    return EXIT.ok;
  },

  async run(context, [file]) {
    assertMayDelegate(process.env);
    const { store } = context;
    const config = await loadConfig(store.root);
    if (file === undefined) {
      throw new CliError("Usage: hello-orca run <plan.json>");
    }
    const text = await readFile(resolve(file), "utf8").catch(() => {
      throw new CliError(`Cannot read ${file}.`);
    });
    const plan = extractPlan(text);
    await headCommit(store.root);
    await excludeStateDir(store.root);
    return execute(context, config, await createPlanTasks(store, plan, config));
  },

  async reply(context, [id, ...words]) {
    assertMayDelegate(process.env);
    const { flags, store } = context;
    const config = await loadConfig(store.root);
    const task = await store.get(number(id, "reply"));
    if (!isFinished(task) || task.sessionId === undefined) {
      throw new CliError(`Task ${String(task.id)} ${isFinished(task) ? "has no session to continue" : `is still ${task.status}`}.`);
    }
    return execute(context, config, [task.id], await textArgument(words, "The reply", flags.file));
  },

  async status({ io, store }, [id]) {
    if (id !== undefined) {
      const task = await store.get(number(id, "status"));
      emit(io, task, () => report(task));
      return EXIT.ok;
    }
    const tasks = await store.list();
    emit(io, { tasks }, () => (tasks.length === 0 ? "No tasks yet." : tasks.map(describe).join("\n")));
    return EXIT.ok;
  },

  async result({ io, store }, [id]) {
    const task = await store.get(number(id, "result"));
    if (!isFinished(task)) {
      throw new CliError(`Task ${String(task.id)} is still ${task.status}.`, EXIT.timeout);
    }
    emit(io, task, () => task.result ?? task.error ?? task.status);
    return exitFor([task]);
  },

  async logs({ io, store }, [id]) {
    const task = await store.get(number(id, "logs"));
    const log = await readFile(store.logPath(task.id), "utf8").catch(() => "");
    emit(io, { id: task.id, log }, () => log.trimEnd());
    return EXIT.ok;
  },

  async wait({ io, flags, store }, ids) {
    const wanted = ids.length === 0 ? (await store.list()).filter((task) => !isFinished(task)).map((task) => task.id) : ids.map((id) => number(id, "wait"));
    const deadline = Date.now() + (flags.timeout ?? 540) * 1000;
    for (;;) {
      const tasks = await Promise.all(wanted.map((id) => store.get(id)));
      const finished = tasks.every(isFinished);
      if (finished || Date.now() >= deadline) {
        emit(io, { tasks }, () => (tasks.length === 0 ? "Nothing is running." : tasks.map(report).join("\n\n")));
        return finished ? exitFor(tasks) : EXIT.timeout;
      }
      await sleep(500);
    }
  },

  async cancel({ io, store }, [id]) {
    const task = await cancelTask(store, number(id, "cancel"));
    emit(io, task, () => describe(task));
    return EXIT.ok;
  },

  async diff({ io, store }, [id]) {
    const task = await store.get(number(id, "diff"));
    if (task.branch === undefined || task.base === undefined) {
      throw new CliError(`Task ${String(task.id)} has no changes of its own.`);
    }
    // From the repository's side, so that the predecessors' commits show as well.
    const diff = await git(store.root, "diff", `HEAD...${task.branch}`);
    emit(io, { id: task.id, branch: task.branch, diff }, () => diff);
    return EXIT.ok;
  },

  async merge({ io, store }, [id]) {
    assertMayDelegate(process.env);
    const task = await store.get(number(id, "merge"));
    if (task.status !== "done" || task.branch === undefined) {
      throw new CliError(`Only a done task with a branch can be merged; task ${String(task.id)} is ${task.status}.`);
    }
    try {
      await git(store.root, "merge", "--no-ff", "-m", `Merge ${task.branch}: ${task.title}`, task.branch);
    } catch (error) {
      await git(store.root, "merge", "--abort").catch(() => "");
      throw error;
    }
    emit(io, { id: task.id, merged: task.branch }, () => `Merged task ${String(task.id)}.`);
    return EXIT.ok;
  },

  async clean({ io, store }) {
    const removed: number[] = [];
    const kept: number[] = [];
    for (const task of await store.list()) {
      if (!isFinished(task) || task.workdir === undefined || task.workdir === store.root) {
        continue;
      }
      // Without --force git keeps a worktree with uncommitted changes.
      const outcome = await git(store.root, "worktree", "remove", task.workdir).then(
        () => removed,
        () => kept,
      );
      outcome.push(task.id);
    }
    await git(store.root, "worktree", "prune");
    emit(io, { removed, kept }, () => `Removed ${String(removed.length)} worktrees.${kept.length === 0 ? "" : ` Kept (uncommitted changes or already gone): ${kept.join(", ")}.`} Branches stay.`);
    return EXIT.ok;
  },

  guide({ io }) {
    io.out(GUIDE);
    return Promise.resolve(EXIT.ok);
  },

  async skill({ io, store }) {
    const directory = join(store.root, ".claude", "skills", "hello-orca");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "SKILL.md"), SKILL);
    emit(io, { path: join(directory, "SKILL.md") }, () => `Claude Code skill written to ${join(directory, "SKILL.md")}.`);
    return EXIT.ok;
  },
};

function teamText(config: TeamConfig): string {
  return config.members
    .map((member) => `  ${member.name.padEnd(10)}  ${member.cli.padEnd(6)}  ${(member.model ?? "default").padEnd(8)}  ${member.access.padEnd(4)}  ${member.role}${member.name === config.planner ? "  (planner)" : ""}`)
    .join("\n");
}

function planText(plan: Plan): string {
  const members = plan.members.map((member) => `  + ${member.name} (${member.cli}, ${member.access}): ${member.role}`);
  const tasks = plan.tasks.map((task) => `  ${task.id}  ${task.member.padEnd(10)}  ${task.title}${task.dependsOn.length === 0 ? "" : `  after ${task.dependsOn.join(",")}`}`);
  return [`Plan for: ${plan.goal}`, ...members, ...tasks].join("\n");
}

/** The background runner: `_run <maxParallel> <ids> [-- <follow-up>]`. */
export async function runDetached(cwd: string, [maxParallel, ids, followUp]: readonly string[]): Promise<number> {
  const store = new TaskStore(await findRoot(cwd));
  stopRunningOnSignal();
  const tasks = await schedule(store, (ids ?? "").split(",").map(Number), Number(maxParallel), followUp === undefined ? {} : { followUp });
  return exitFor(tasks);
}

export async function runLocal(command: string, args: string[], flags: Flags, io: Io, cwd: string): Promise<number> {
  const handler = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (handler === undefined) {
    throw new CliError(`Unknown command "${command}". Run \`hello-orca help\`.`);
  }
  const store = new TaskStore(command === "guide" ? cwd : await findRoot(cwd));
  return handler({ io, flags, store }, args);
}
