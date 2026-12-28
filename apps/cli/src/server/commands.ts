import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import {
  ChangeSet,
  ChatMessage,
  ChatMessageListResponse,
  isActiveJobStatus,
  Job,
  JobListResponse,
  JobOutputPage,
  Plan,
  ProjectListResponse,
  ProjectTeam,
  ProjectTeamListResponse,
  TeamTemplateListResponse,
  WorkspaceListResponse,
} from "@orca/protocol";
import { z } from "zod";
import type { Flags } from "../args.js";
import { CliError, EXIT } from "../errors.js";
import { emit, sleep, type Io } from "../io.js";
import { assertMayDelegate } from "../local/runner.js";
import { ApiClient } from "./client.js";
import { deleteSession, loadSession, saveSession, type Session } from "./session.js";

const HELP = `hello-orca server: coordinate the teams of a running hello-orca instance.

  login <url> --email <address>   password from HELLO_ORCA_PASSWORD or asked for
  logout
  projects | use <name>           choose the project the commands act on
  team                            teams and agents with their @handles
  templates | team-add <name>     add a team from a workspace template
  delegate <handle> "<task>"      start a job
  ask "<goal>"                    give a goal to the coordinator, which plans and delegates
  jobs | status <n> | result <n> | logs <n>
  wait <n>                        until the job and its sub-tasks finish  [--timeout seconds]
  reply <n> "<text>"              write in the job's thread
  answer <n> ["<text>"]           answer the job's question  [--choice 0]
  approve <n> | reject <n>        the plan of a job
  merge <n>                       approve and merge the job's pull requests
  cancel <n>`;

interface Project {
  readonly api: ApiClient;
  /** `workspaces/<w>/projects/<p>` */
  readonly path: string;
  readonly workspaceId: string;
}

async function project(session: Session): Promise<Project> {
  if (session.project === undefined) {
    throw new CliError("No project chosen. Run `hello-orca server use <name>`.");
  }
  const { workspaceId, projectId } = session.project;
  return Promise.resolve({ api: new ApiClient(session.url, session.token), path: `workspaces/${workspaceId}/projects/${projectId}`, workspaceId });
}

async function allProjects(api: ApiClient): Promise<{ workspaceId: string; workspace: string; projectId: string; name: string }[]> {
  const { workspaces } = await api.get(WorkspaceListResponse, "workspaces");
  const lists = await Promise.all(
    workspaces.map(async (workspace) =>
      (await api.get(ProjectListResponse, `workspaces/${workspace.id}/projects`)).projects
        .filter((entry) => entry.archivedAt === null)
        .map((entry) => ({ workspaceId: workspace.id, workspace: workspace.name, projectId: entry.id, name: entry.name })),
    ),
  );
  return lists.flat();
}

function readPassword(): Promise<string> {
  const fromEnvironment = process.env["HELLO_ORCA_PASSWORD"];
  if (fromEnvironment !== undefined) {
    return Promise.resolve(fromEnvironment);
  }
  if (!process.stdin.isTTY) {
    throw new CliError("Set HELLO_ORCA_PASSWORD or run login in a terminal.");
  }
  process.stderr.write("Password: ");
  // The typed characters are swallowed.
  const muted = new Writable({ write: (_chunk, _encoding, done) => {
    done();
  } });
  const lines = createInterface({ input: process.stdin, output: muted, terminal: true });
  return new Promise((resolve) => {
    lines.question("", (answer) => {
      lines.close();
      process.stderr.write("\n");
      resolve(answer);
    });
  });
}

async function jobs({ api, path }: Project): Promise<Job[]> {
  return (await api.get(JobListResponse, `${path}/jobs`)).jobs;
}

/** The job with this number; a retry keeps the number, so the latest attempt counts. */
function jobOf(list: readonly Job[], value: string | undefined): Job {
  const number = Number(value?.replace(/^#/, ""));
  const job = list.filter((entry) => entry.number === number).sort((a, b) => b.attempt - a.attempt)[0];
  if (job === undefined) {
    throw new CliError(`There is no job ${value ?? "(missing)"}.`);
  }
  return job;
}

async function thread({ api, path }: Project, job: Job): Promise<ChatMessage[]> {
  return (await api.get(ChatMessageListResponse, `${path}/messages?threadId=${job.workThreadId}&limit=100`)).messages;
}

function describe(job: Job): string {
  const reason = job.queueReason === null ? "" : `  (${job.queueReason})`;
  return `#${String(job.number)}  ${job.status.padEnd(17)}  @${job.agentHandle}  ${(job.instruction.split("\n")[0] ?? "").slice(0, 70)}${reason}`;
}

/** What a job waits for from a human: an open question or a proposed plan. */
async function pending(target: Project, job: Job, messages: readonly ChatMessage[]): Promise<{ question?: ChatMessage; plan?: Plan }> {
  const question = messages.find((message) => message.question?.status === "pending" && !message.question.mirror);
  const planId = [...messages].reverse().find((message) => message.planId !== null)?.planId;
  const plan = planId === undefined || planId === null ? undefined : await target.api.get(Plan, `${target.path}/plans/${planId}`);
  return { ...(question === undefined ? {} : { question }), ...(plan?.status === "proposed" ? { plan } : {}) };
}

function pendingText(job: Job, waiting: { question?: ChatMessage; plan?: Plan }): string {
  const parts: string[] = [];
  if (waiting.question !== undefined) {
    const options = waiting.question.question?.options.map((option, index) => `  --choice ${String(index)}  ${option.label}`) ?? [];
    parts.push([`Question: ${waiting.question.body}`, ...options, `Answer with: hello-orca server answer ${String(job.number)} "<text>"`].join("\n"));
  }
  if (waiting.plan !== undefined) {
    parts.push(`Proposed plan: ${waiting.plan.summary}\n${waiting.plan.tasks.map((task) => `  ${task.key}  ${task.target}`).join("\n")}\nDecide with: hello-orca server approve|reject ${String(job.number)}`);
  }
  return parts.join("\n\n");
}

/** Posts a message in the main chat and returns the job it started. */
async function start(target: Project, body: string): Promise<Job> {
  const message = await target.api.post(ChatMessage, `${target.path}/messages`, { body });
  const list = await jobs(target);
  const job = list.find((entry) => entry.id === message.jobId || entry.threadRootMessageId === message.id);
  if (job === undefined) {
    throw new CliError("The message was posted, but no job was started (does the project have a coordinator or this team any agents?).", EXIT.failed);
  }
  return job;
}

function words(values: readonly string[], what: string): string {
  const text = values.join(" ").trim();
  if (text === "") {
    throw new CliError(`${what} is missing.`);
  }
  return text;
}

export async function runServer(command: string, args: string[], flags: Flags, io: Io): Promise<number> {
  if (command === "help") {
    io.out(HELP);
    return EXIT.ok;
  }
  if (command === "login") {
    const [address] = args;
    if (address === undefined || flags.email === undefined || !/^https?:\/\//.test(address)) {
      throw new CliError("Usage: hello-orca server login <http(s)://host> --email <address>");
    }
    const url = address.replace(/\/+$/, "");
    const token = await new ApiClient(url).login(flags.email, await readPassword());
    await saveSession({ url, token });
    emit(io, { url }, () => `Signed in to ${url}. Next: hello-orca server projects`);
    return EXIT.ok;
  }
  const session = await loadSession();
  const api = new ApiClient(session.url, session.token);
  if (command === "logout") {
    await api.post(z.unknown(), "auth/logout").catch(() => undefined);
    await deleteSession();
    emit(io, { ok: true }, () => "Signed out.");
    return EXIT.ok;
  }
  if (command === "projects") {
    const projects = await allProjects(api);
    emit(io, { projects }, () => projects.map((entry) => `${entry.workspaceId === session.project?.workspaceId && entry.projectId === session.project.projectId ? "*" : " "} ${entry.name}  (${entry.workspace})`).join("\n"));
    return EXIT.ok;
  }
  if (command === "use") {
    const wanted = words(args, "The project name");
    const matches = (await allProjects(api)).filter((entry) => entry.projectId === wanted || entry.name.toLowerCase() === wanted.toLowerCase());
    const [match, second] = matches;
    if (match === undefined || second !== undefined) {
      throw new CliError(match === undefined ? `No project "${wanted}".` : `Several projects are called "${wanted}"; use the id from \`server projects --json\`.`);
    }
    await saveSession({ ...session, project: { workspaceId: match.workspaceId, projectId: match.projectId, name: match.name } });
    emit(io, match, () => `Using ${match.name}.`);
    return EXIT.ok;
  }

  const target = await project(session);
  switch (command) {
    case "team": {
      const { teams } = await target.api.get(ProjectTeamListResponse, `${target.path}/teams`);
      emit(io, { teams }, () =>
        teams
          .map((team) => [`@${team.handle}  ${team.name}`, ...team.agents.map((agent) => `  @${agent.handle}  ${agent.capability} ${agent.model ?? "default"}  ${agent.name}`)].join("\n"))
          .join("\n"),
      );
      return EXIT.ok;
    }
    case "templates": {
      const { templates } = await target.api.get(TeamTemplateListResponse, `workspaces/${target.workspaceId}/team-templates`);
      emit(io, { templates }, () => templates.map((template) => `${template.name}  (@${template.handle}, ${String(template.agents.length)} agents)`).join("\n"));
      return EXIT.ok;
    }
    case "team-add": {
      const wanted = words(args, "The template name").toLowerCase();
      const { templates } = await target.api.get(TeamTemplateListResponse, `workspaces/${target.workspaceId}/team-templates`);
      const template = templates.find((entry) => entry.name.toLowerCase() === wanted || entry.handle === wanted);
      if (template === undefined) {
        throw new CliError(`No template "${wanted}". Run \`hello-orca server templates\`.`);
      }
      const team = await target.api.post(ProjectTeam, `${target.path}/teams`, { templateId: template.id });
      emit(io, team, () => `Added @${team.handle} with ${String(team.agents.length)} agents.`);
      return EXIT.ok;
    }
    case "delegate":
    case "ask": {
      assertMayDelegate(process.env);
      let body: string;
      if (command === "delegate") {
        const [raw, ...task] = args;
        const handle = (raw ?? "").replace(/^@/, "");
        const { teams } = await target.api.get(ProjectTeamListResponse, `${target.path}/teams`);
        const handles = teams.flatMap((team) => [team.handle, ...team.agents.map((agent) => agent.handle)]);
        // An unknown handle would silently go to the coordinator.
        if (!handles.includes(handle)) {
          throw new CliError(`No team or agent "@${handle}". There are: ${handles.map((entry) => `@${entry}`).join(", ")}.`);
        }
        body = `@${handle} ${words(task, "The task")}`;
      } else {
        body = words(args, "The goal");
      }
      const job = await start(target, body);
      emit(io, job, () => `${describe(job)}\nFollow with: hello-orca server wait ${String(job.number)}`);
      return EXIT.ok;
    }
    case "jobs": {
      const list = await jobs(target);
      emit(io, { jobs: list }, () => list.map(describe).join("\n"));
      return EXIT.ok;
    }
    default:
      return runJobCommand(target, command, args, flags, io);
  }
}

async function runJobCommand(target: Project, command: string, [value, ...rest]: string[], flags: Flags, io: Io): Promise<number> {
  const job = jobOf(await jobs(target), value);
  const jobPath = `${target.path}/jobs/${job.id}`;
  switch (command) {
    case "status": {
      const waiting = await pending(target, job, await thread(target, job));
      emit(io, { job, ...waiting }, () => [describe(job), job.error ?? "", pendingText(job, waiting)].filter((part) => part !== "").join("\n\n"));
      return EXIT.ok;
    }
    case "result": {
      const messages = (await thread(target, job)).filter((message) => message.kind === "agent");
      const own = messages.filter((message) => message.jobId === job.id);
      const shown = own.length > 0 ? own : messages;
      emit(io, { job, messages: shown }, () => shown.map((message) => `${message.authorName ?? "agent"}: ${message.body}`).join("\n\n"));
      return EXIT.ok;
    }
    case "logs": {
      const chunks: { kind: string; text: string }[] = [];
      for (let after = 0; ; ) {
        const page = await target.api.get(JobOutputPage, `${jobPath}/output?afterSeq=${String(after)}`);
        chunks.push(...page.entries.flatMap((entry) => entry.chunks));
        const last = page.entries.at(-1)?.seq;
        if (last === undefined) {
          break;
        }
        after = last;
      }
      emit(io, { job, chunks }, () => chunks.map((chunk) => (chunk.kind === "tool" ? `> ${chunk.text}` : chunk.text)).join("\n"));
      return EXIT.ok;
    }
    case "wait": {
      const deadline = Date.now() + (flags.timeout ?? 540) * 1000;
      for (;;) {
        const all = await jobs(target);
        const current = jobOf(all, value);
        const family = all.filter((entry) => entry.id === current.id || entry.workJobId === current.id);
        const active = family.filter((entry) => isActiveJobStatus(entry.status));
        const asking = active.find((entry) => entry.status === "waiting_for_input");
        const settled = active.length === 0 || asking !== undefined;
        if (settled || Date.now() >= deadline) {
          const waiting = settled ? await pending(target, current, await thread(target, current)) : {};
          emit(io, { jobs: family, ...waiting }, () => [family.map(describe).join("\n"), pendingText(current, waiting)].filter((part) => part !== "").join("\n\n"));
          if (waiting.plan !== undefined || asking !== undefined) {
            return EXIT.needsInput;
          }
          return !settled ? EXIT.timeout : current.status === "succeeded" ? EXIT.ok : EXIT.failed;
        }
        await sleep(3000);
      }
    }
    case "reply": {
      assertMayDelegate(process.env);
      const message = await target.api.post(ChatMessage, `${target.path}/messages`, { body: words(rest, "The reply"), threadId: job.workThreadId });
      emit(io, message, () => "Sent.");
      return EXIT.ok;
    }
    case "answer": {
      const { question } = await pending(target, job, await thread(target, job));
      const id = question?.question?.id;
      if (id === undefined) {
        throw new CliError(`Job ${String(job.number)} has no open question.`);
      }
      const text = rest.join(" ").trim();
      if (text === "" && flags.choice === undefined) {
        throw new CliError("Give an answer text or --choice.");
      }
      const message = await target.api.post(ChatMessage, `${target.path}/questions/${id}/answer`, { text, choice: flags.choice ?? null });
      emit(io, message, () => "Answered.");
      return EXIT.ok;
    }
    case "approve":
    case "reject": {
      // Approving is a human's decision: a delegated agent may not take it.
      assertMayDelegate(process.env);
      const { plan } = await pending(target, job, await thread(target, job));
      if (plan === undefined) {
        throw new CliError(`Job ${String(job.number)} has no plan waiting for a decision.`);
      }
      const decided = await target.api.post(Plan, `${target.path}/plans/${plan.id}/${command}`);
      emit(io, decided, () => `Plan ${command === "approve" ? "approved" : "rejected"}.`);
      return EXIT.ok;
    }
    case "merge": {
      assertMayDelegate(process.env);
      const changeSet = await target.api.post(ChangeSet, `${jobPath}/change-set/approve-and-merge`);
      emit(io, changeSet, () => `Change set ${changeSet.status}.${changeSet.error === null ? "" : ` ${changeSet.error}`}`);
      return EXIT.ok;
    }
    case "cancel": {
      const cancelled = await target.api.post(Job, `${jobPath}/cancel`);
      emit(io, cancelled, () => describe(cancelled));
      return EXIT.ok;
    }
    default:
      throw new CliError(`Unknown command "${command}". Run \`hello-orca server help\`.`);
  }
}
