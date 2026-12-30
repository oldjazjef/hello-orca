import { type AssignJobMessage, AgentToolName, BoardToolName, DEFAULT_JOB_HARNESS, expandVariableRefs, FileToolName, type JobHarness, jobBranchName, MEMORY_MAX_CHARS, ReferenceToolName, type RepositorySpec } from "@orca/protocol";
import { z } from "zod";
import { CONTAINER_FILES_DIR } from "./file-bridge.js";
import { effortOf } from "./provider-plan.js";

// Pure functions for a job's steps: paths, argument lists (without a shell), prompt, commit texts and links.
// Nothing here executes anything; `DockerJobExecutor` does that.

/** Folder in the container in which the repositories are cloned (created by the runner image's entrypoint). */
export const PROJECT_ROOT = "/project";
/** Folder in the container for the jobs' worktrees (created by the runner image, writable). */
export const WORK_ROOT = "/work";

/** Name of the hello-orca MCP server in the MCP configuration; Claude calls its tools `mcp__<name>__<tool>`. */
export const ORCA_MCP_SERVER = "orca";
/** Location of the runner MCP server in the runner image (see `images/runner/Dockerfile`). */
export const ORCA_MCP_ENTRY = "/opt/orca/runner-mcp/dist/index.js";
/**
 * Name of the built-in browser in the MCP configuration: Playwright MCP (`@playwright/mcp`) with a Chromium headless
 * shell in the runner image. Claude calls its tools `mcp__browser__browser_navigate` etc.
 */
export const BROWSER_MCP_SERVER = "browser";
/** Command of the Playwright MCP server in the runner image (global npm package `@playwright/mcp`). */
export const BROWSER_MCP_COMMAND = "playwright-mcp";
/** Hosts the browser reaches directly, not through the egress proxy: the runner container's own loopback. */
export const BROWSER_PROXY_BYPASS = "localhost,127.0.0.1,[::1]";
/** Fixed link to the Chromium headless shell in the runner image (independent of Playwright revision and architecture). */
export const BROWSER_EXECUTABLE = "/usr/local/bin/orca-headless-shell";
/** Tools of the runner MCP that Claude may use without asking (FR-MCP-02/03/05). */
export const ORCA_TOOLS = [...AgentToolName.options, ...FileToolName.options, ...ReferenceToolName.options, ...BoardToolName.options] as const;

/** The job's resolved harness; older servers send none, then the built-in functions count as on. */
export function harnessOf(job: Pick<AssignJobMessage, "harness">): JobHarness {
  return job.harness ?? DEFAULT_JOB_HARNESS;
}

/** Groups of hello-orca tools that a plugin switches on or off. */
export type ToolGroup = "scratchpad" | "board" | "memory";

function groupOfTool(tool: (typeof ORCA_TOOLS)[number]): ToolGroup | undefined {
  if (FileToolName.safeParse(tool).success || ReferenceToolName.safeParse(tool).success || tool === "request_review") {
    return "scratchpad";
  }
  if (BoardToolName.safeParse(tool).success) {
    return "board";
  }
  return tool === "memory_write" ? "memory" : undefined;
}

/** The tool groups offered in the job: Files and Board per plugin, memory only for the coordinator. */
export function toolGroupsOf(job: Pick<AssignJobMessage, "harness" | "coordinator">): ToolGroup[] {
  const harness = harnessOf(job);
  const groups: ToolGroup[] = [];
  if (harness.scratchpad) {
    groups.push("scratchpad");
  }
  if (harness.board) {
    groups.push("board");
  }
  if (job.coordinator === true && harness.memoryEnabled === true) {
    groups.push("memory");
  }
  return groups;
}

/** The hello-orca tools this job may use. */
export function orcaToolsOf(job: Pick<AssignJobMessage, "harness" | "coordinator">): (typeof ORCA_TOOLS)[number][] {
  const groups = toolGroupsOf(job);
  return ORCA_TOOLS.filter((tool) => {
    const group = groupOfTool(tool);
    return group === undefined || groups.includes(group);
  });
}

/** The project's environment variables as a table (name → value). */
export function projectEnv(job: Pick<AssignJobMessage, "harness">): Record<string, string> {
  return Object.fromEntries(harnessOf(job).env.map((variable) => [variable.name, variable.value]));
}

/** The project's secret values; the host redacts them in the output. */
export function secretValues(job: Pick<AssignJobMessage, "harness">): string[] {
  return harnessOf(job)
    .env.filter((variable) => variable.secret && variable.value.length >= 4)
    .map((variable) => variable.value);
}

/** The project's custom MCP servers with `${NAME}` references substituted (the project's variables). */
export function customMcpServers(job: Pick<AssignJobMessage, "harness">): { name: string; command: string; args: string[]; env: Record<string, string> }[] {
  const variables = new Map(harnessOf(job).env.map((variable) => [variable.name, variable.value]));
  return harnessOf(job).mcpServers.map((server) => ({
    name: server.name,
    command: server.command,
    args: server.args.map((arg) => expandVariableRefs(arg, variables)),
    env: Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, expandVariableRefs(value, variables)])),
  }));
}

/**
 * Upper limit for a tool call before Claude or Codex aborts it. A question or review to a human can stay open for a
 * long time (an afternoon, overnight); hence 24 hours. The job's time limit pauses meanwhile (see `humanWaitMs`).
 */
export const MCP_TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
/**
 * Upper limit for a single call to the built-in browser. Nobody is waiting for a human there, so the 24 hours above would
 * only let a script that hangs in the page eat the job's whole time limit.
 */
export const BROWSER_TOOL_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * Start template within `setsid`: the command is then the leader of its own process group. Its PID is in
 * `$0` and is at the same time the group ID; then replaces itself with the command `$@` (no shell parsing of user data).
 */
const LAUNCH_SCRIPT = 'echo $$ > "$0" && exec "$@"';
/** Sends the signal `$1` to the whole process group from the PID file `$0` (incl. child processes); if it is missing, that is not an error. */
const SIGNAL_SCRIPT = 'pid="$(cat "$0")" && kill -s "$1" -- "-$pid" 2>/dev/null; exit 0';
/**
 * Ends every process whose working folder is `$0` or below it: TERM, then KILL for those still there two seconds later.
 * An agent's dev server runs in its own process group and therefore survives the end of the agent. The script itself
 * runs in `/`, so it never meets itself. Already ended processes and foreign users are not an error.
 */
const END_LEFTOVERS_SCRIPT = [
  "cd /",
  "leftovers() {",
  '  for entry in /proc/[0-9]*; do',
  '    folder="$(readlink "$entry/cwd" 2>/dev/null)" || continue',
  '    case "$folder" in "$1" | "$1/"* | "$1 (deleted)") echo "${entry#/proc/}" ;; esac',
  "  done",
  "}",
  'pids="$(leftovers "$0")"',
  '[ -n "$pids" ] || exit 0',
  "kill -s TERM $pids 2>/dev/null",
  "sleep 2",
  'pids="$(leftovers "$0")"',
  '[ -z "$pids" ] || kill -s KILL $pids 2>/dev/null',
  "exit 0",
].join("\n");

/** Git refs and branch names passed as an argument: no leading hyphen, no spaces, no `..`. */
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function isSafeRef(value: string): boolean {
  return SAFE_REF.test(value) && !value.includes("..") && !value.endsWith("/") && !value.endsWith(".lock");
}

/** Checks a job's inputs before anything happens in the container; `undefined` if everything fits. */
export function validateJob(job: AssignJobMessage): string | undefined {
  if (!isSafeRef(job.branch)) {
    return `Invalid branch name "${job.branch}".`;
  }
  const unsafe = job.repositories.find((repository) => !isSafeRef(repository.defaultBranch));
  if (unsafe !== undefined) {
    return `Invalid default branch for "${unsafe.alias}".`;
  }
  const unsafeBase = job.baseBranches?.find((base) => !isSafeRef(base));
  if (unsafeBase !== undefined) {
    return `Invalid base branch "${unsafeBase}".`;
  }
  return undefined;
}

export function jobWorkDir(jobNumber: number): string {
  return `${WORK_ROOT}/job-${String(jobNumber)}`;
}

export function repoPath(alias: string): string {
  return `${PROJECT_ROOT}/${alias}`;
}

export function worktreePath(jobNumber: number, alias: string): string {
  return `${jobWorkDir(jobNumber)}/${alias}`;
}

/**
 * Folder for screenshots, page snapshots and downloads of the browser. It lies in the job folder but outside every
 * worktree, so it never ends up in a commit, and is cleaned up with the job folder.
 */
export function browserOutputDir(jobNumber: number): string {
  return `${jobWorkDir(jobNumber)}/.browser`;
}

export function pidFilePath(jobNumber: number): string {
  return `/tmp/orca-job-${String(jobNumber)}.pid`;
}

/** Working directory of the CLI: for one repository its worktree, otherwise the job folder with a subfolder per repository. */
export function workingDirectory(job: AssignJobMessage): string {
  const [only, ...others] = job.repositories;
  if (only !== undefined && others.length === 0) {
    return worktreePath(job.jobNumber, only.alias);
  }
  return jobWorkDir(job.jobNumber);
}

/** First line of the task, shortened; basis for commit subject and PR title. */
export function instructionHeadline(instruction: string): string {
  const first = instruction.split("\n")[0]?.trim() ?? "";
  if (first === "") {
    return "Task";
  }
  return first.length > 72 ? `${first.slice(0, 71)}…` : first;
}

/** Subject of every commit of the job (FR-AUD-02): `Orca-Job #<n>: <task>`. */
export function commitSubject(job: AssignJobMessage): string {
  return `Orca-Job #${String(job.jobNumber)}: ${instructionHeadline(job.prompt.instruction)}`;
}

/** Name of a tool as Claude sees it in `--allowedTools` and in the prompt. */
export function mcpToolName(tool: (typeof ORCA_TOOLS)[number]): string {
  return `mcp__${ORCA_MCP_SERVER}__${tool}`;
}

/**
 * Claude Code tools that change nothing in the repository and run without asking in every mode: web search, fetching web pages,
 * subagents (`Agent`) and the task list. With them every agent can research like Claude Code itself
 * and split up work; subagents have at most the tools of their job.
 */
export const CLAUDE_HELPER_TOOLS: readonly string[] = ["WebSearch", "WebFetch", "Agent", "TodoWrite"];

/**
 * Tools that Claude has available at all in mode `read_only` (`--tools`): reading and the helper tools.
 * Writing tools (Edit, Write, MultiEdit, NotebookEdit) and Bash are missing entirely; the CLI cannot
 * call them even if the model tried. The hello-orca tools are added via `--allowedTools`.
 */
export const CLAUDE_READ_ONLY_TOOLS: readonly string[] = ["Read", "Glob", "Grep", ...CLAUDE_HELPER_TOOLS];

/**
 * Commands the coordinator must not run despite full tools: it publishes nothing itself. Code changes
 * go to the teams as a plan, merging happens only via `merge_change_set`, where hello-orca checks permissions and checks.
 */
export const COORDINATOR_DENIED_COMMANDS: readonly string[] = ["git push", "gh pr create", "gh pr merge"];

/** Rule for `--allowedTools` that allows an approved command prefix, e.g. `Bash(pnpm test:*)`. */
export function bashRuleFor(prefix: string): string {
  return `Bash(${prefix}:*)`;
}

/** Rule for `--allowedTools` that allows reading everything below an absolute folder, e.g. `Read(//work/job-1/.browser/**)`. */
export function readRuleFor(folder: string): string {
  return `Read(/${folder}/**)`;
}

/** What Claude needs to know about a job's permissions: the agent's mode and whether it is a coordinator run. */
export type PermissionContext = Pick<AssignJobMessage, "permissions" | "coordinator" | "harness" | "jobNumber">;

/**
 * Flags with which Claude enforces the agent's permission mode (FR-TEAM-02). No shell, every element is one
 * Argument:
 * - Coordinator: `--dangerously-skip-permissions` like `full`, i.e. shell, files, web and subagents in the isolated
 *   runner so that it handles small tasks (trying things out, screenshots, installing dependencies) itself. It
 *   stays `read_only`: hello-orca commits and pushes nothing after its run, and publishing is forbidden for it
 *   (`--disallowedTools`, see `claudeDisallowedTools`).
 * - `read_only`: only reading and helper tools (`--tools`) and `dontAsk`, i.e. nothing outside the approved list.
 * - `edit`: `acceptEdits` and the whole shell (`Bash` in `--allowedTools`): commands run in the isolated runner.
 * - `edit_and_run`: `acceptEdits`, but only one `Bash(<prefix>:*)` rule per approved prefix.
 * - `full`: `--dangerously-skip-permissions`; the runner is an isolated container (see the host's README).
 */
export function claudePermissionArgs(job: PermissionContext): string[] {
  if (job.coordinator === true) {
    return ["--dangerously-skip-permissions"];
  }
  switch (job.permissions.mode) {
    case "read_only":
      return ["--tools", CLAUDE_READ_ONLY_TOOLS.join(","), "--permission-mode", "dontAsk"];
    case "edit":
    case "edit_and_run":
      return ["--permission-mode", "acceptEdits"];
    case "full":
      return ["--dangerously-skip-permissions"];
  }
}

/**
 * Tools Claude may use without asking: the hello-orca tools, all tools of the browser (a rule without a
 * tool name applies to the whole MCP server) and reading its screenshots (their folder lies outside the working
 * directory, where Claude otherwise asks), the helper tools (web, subagents, task list) and, in mode
 * `edit` the whole shell and in `edit_and_run` the approved commands. Browser and helper tools are allowed in every mode, also in `read_only`: they change
 * no files in the repository and run isolated in the runner container.
 */
export function claudeAllowedTools(job: PermissionContext): string[] {
  const { permissions } = job;
  const commands = job.coordinator === true ? [] : permissions.mode === "edit" ? ["Bash"] : permissions.mode === "edit_and_run" ? permissions.allowedCommands.map(bashRuleFor) : [];
  const harness = harnessOf(job);
  return [
    ...orcaToolsOf(job).map(mcpToolName),
    ...(harness.browser ? [`mcp__${BROWSER_MCP_SERVER}`, readRuleFor(browserOutputDir(job.jobNumber))] : []),
    ...harness.mcpServers.map((server) => `mcp__${server.name}`),
    ...CLAUDE_HELPER_TOOLS,
    ...commands,
  ];
}

/** Forbidden commands (`--disallowedTools`); prohibitions also apply with `--dangerously-skip-permissions`. Only for the coordinator. */
export function claudeDisallowedTools(job: PermissionContext): string[] {
  return job.coordinator === true ? COORDINATOR_DENIED_COMMANDS.map(bashRuleFor) : [];
}

/**
 * Arguments for a job's Playwright MCP server:
 * - `--headless` and the headless shell (`--executable-path`): no screen in the container, smaller image.
 * - `--isolated`: the browser profile lives in memory only; no job sees another's cookies or sign-ins.
 * - `--no-sandbox`: Chromium's own sandbox needs user namespaces, which Docker's default seccomp profile
 *   forbids. The runner container provides the isolation.
 * - `--output-dir`: screenshots and snapshots end up in `browserOutputDir`.
 * - `--proxy-server` (only with a network allowlist): Chromium goes through the runner's egress proxy, without exceptions
 *   the browser only reaches allowed hosts. `--proxy-bypass` lists the loopback addresses (`BROWSER_PROXY_BYPASS`): Playwright otherwise
 *   forces even `localhost` through the proxy (`<-loopback>`), and the proxy rightly refuses loopback and IP addresses. Loopback
 *   is the runner container's own network namespace, so the agent's dev server stays reachable without opening the host or LAN.
 */
export function browserMcpArgs(jobNumber: number, proxyUrl?: string): string[] {
  return [
    "--headless",
    "--isolated",
    "--no-sandbox",
    "--executable-path",
    BROWSER_EXECUTABLE,
    "--output-dir",
    browserOutputDir(jobNumber),
    ...(proxyUrl === undefined ? [] : ["--proxy-server", proxyUrl, "--proxy-bypass", BROWSER_PROXY_BYPASS]),
  ];
}

/**
 * MCP configuration of the browser as a JSON string; `claude --mcp-config` takes files and JSON strings. `timeout` applies to
 * this server only and overrides `MCP_TOOL_TIMEOUT`.
 */
export function browserMcpConfigText(jobNumber: number, proxyUrl?: string): string {
  const server = { command: BROWSER_MCP_COMMAND, args: browserMcpArgs(jobNumber, proxyUrl), timeout: BROWSER_TOOL_TIMEOUT_MS };
  return JSON.stringify({ mcpServers: { [BROWSER_MCP_SERVER]: server } });
}

/**
 * Content of the MCP configuration for `claude --mcp-config`: starts the runner MCP server and passes it the job's socket
 * and the staging folder of Files. The server gets no credentials; it only talks to the host over
 * den Socket.
 */
export function mcpConfigText(socketPath: string, groups?: readonly ToolGroup[], jobNumber?: number): string {
  const config = {
    mcpServers: {
      [ORCA_MCP_SERVER]: {
        command: "node",
        args: [ORCA_MCP_ENTRY],
        // Without it the MCP server offers all tools (old configurations); with it only the named groups.
        // ORCA_MCP_JOB names the author of entries the agent records in references.
        env: {
          ORCA_MCP_SOCKET: socketPath,
          ORCA_MCP_FILES_DIR: CONTAINER_FILES_DIR,
          ...(groups === undefined ? {} : { ORCA_MCP_GROUPS: groups.join(",") }),
          ...(jobNumber === undefined ? {} : { ORCA_MCP_JOB: String(jobNumber) }),
        },
      },
    },
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * Second MCP configuration (JSON string): the browser if the plugin is on, and the project's custom MCP servers.
 * `undefined` if both are missing.
 */
export function extraMcpConfigText(job: Pick<AssignJobMessage, "harness" | "jobNumber">, proxyUrl?: string): string | undefined {
  const servers: Record<string, { command: string; args: string[]; env?: Record<string, string>; timeout?: number }> = {};
  if (harnessOf(job).browser) {
    servers[BROWSER_MCP_SERVER] = { command: BROWSER_MCP_COMMAND, args: browserMcpArgs(job.jobNumber, proxyUrl), timeout: BROWSER_TOOL_TIMEOUT_MS };
  }
  for (const server of customMcpServers(job)) {
    servers[server.name] = { command: server.command, args: server.args, ...(Object.keys(server.env).length === 0 ? {} : { env: server.env }) };
  }
  return Object.keys(servers).length === 0 ? undefined : JSON.stringify({ mcpServers: servers });
}

/**
 * How long the first turn waits for MCP servers that are still starting. Servers from `--mcp-config` get only about
 * 2 seconds by default (https://code.claude.com/docs/en/agent-sdk/mcp#connection-timing); a cold runner can take longer
 * to start the hello-orca MCP server, and the agent's first turn then has none of its tools (shown with the end-to-end
 * tests and an MCP server that starts 5 s late: the coordinator could not call `propose_plan`). The wait ends as soon
 * as the servers are connected.
 */
export const MCP_STARTUP_WAIT_MS = 30_000;

/** Environment for `claude` in the container: the time limit for tool calls (question to a human) and the startup wait for MCP servers. */
export function claudeEnv(): Record<string, string> {
  return { MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS), CLAUDE_CODE_MCP_STARTUP_WAIT_MS: String(MCP_STARTUP_WAIT_MS) };
}

/**
 * Note on the project's references (style guides, brands, characters, places, templates…): which exist and that work
 * about them must follow them. Consistency across many tasks only works if every task starts from the same reference.
 */
export function referencesNote(job: Pick<AssignJobMessage, "references">): string {
  const intro = `- References (style guides, brands, characters, places, templates…) keep work consistent across tasks; each is a folder references/<slug>/ in Files. When a human settles something about one, record it with ${mcpToolName("record_reference")} so the next task knows it.`;
  const references = job.references ?? [];
  if (references.length === 0) {
    return `${intro} The project has no references yet; if humans want something to stay consistent, suggest creating one in Files → References.`;
  }
  const listed = references.map((reference) => `${reference.name} (${reference.kind}, slug ${reference.slug}, ${String(reference.imageCount)} images${reference.fileCount > 0 ? `, ${String(reference.fileCount)} other files` : ""})`).join("; ");
  return `${intro} This project has: ${listed}. Before you create or change anything that one of them applies to, call ${mcpToolName("read_reference")} and follow it strictly: every fixed rule, only its palette, its prompt template and its files as input or model. Put images into Files and have them reviewed with ${mcpToolName("request_review")} (reference set) before you call them done; rework what is rejected.`;
}

/**
 * Rule guard: the approved rules double as checks. Before the job ends, the agent reviews its own change against them
 * (the verify command only runs what the project configured) and reports violations with the rule ID.
 */
export const RULE_GUARD_NOTE = "\n  Rule check: before you finish, review your change against the rules above (also after the verify command is green). For each rule that your change breaks, fix it, or if you cannot, name it in your final message as \"Rule violation [<rule id>]: <what and why>\". End your final message with one line \"Rules checked: <number> (violations: <number>)\".";

/** The approved rules of the knowledge briefing with the rule check; empty without rules. */
function approvedRulesNote(knowledge: NonNullable<AssignJobMessage["knowledge"]>): string {
  return knowledge.rules.length === 0 ? "" : `\n  Approved rules of this project (follow them):\n${knowledge.rules.map((rule) => `  - [${rule.id}] ${rule.title}${rule.body === "" ? "" : `: ${rule.body.replace(/\s+/g, " ")}`}`).join("\n")}${RULE_GUARD_NOTE}`;
}

/**
 * Note on the project's knowledge base: the tools, how to use them, and (unless the project's proactivity is off) the
 * approved rules every job should know. The server decides which rules go in (`knowledge`); the note only formats them.
 */
export function knowledgeNote(job: Pick<AssignJobMessage, "knowledge">): string {
  const intro = `- Knowledge base (requirements, decisions, rules, facts, with sources): search it with ${mcpToolName("knowledge_search")} before you make a decision or an assumption, follow what it says and cite the entry IDs (in square brackets). ${mcpToolName("knowledge_related")} with depth 2 shows the why-chain, ${mcpToolName("knowledge_insights")} the gaps and contradictions of an area before you plan in it. Entries marked UNCERTAIN are not reviewed yet: treat them as hints. If you find nothing on a question that matters, do not guess: ask a human with ${mcpToolName("ask_human")} and record the answer with ${mcpToolName("knowledge_propose")} (sourceKind "human_answer"). Also propose what you learn that later tasks need; search first so you create no duplicates, and never include secrets. When your work implements a requirement or adds a test for one, attach it with ${mcpToolName("knowledge_link")}. ${mcpToolName("knowledge_documents")} lists documents that connectors imported.`;
  const knowledge = job.knowledge;
  if (knowledge === undefined) {
    return intro;
  }
  const proactivity: Record<typeof knowledge.proactivity, string> = {
    off: "",
    silent: " Use the knowledge quietly; do not mention it unless it matters for the result.",
    hints: " Point out relevant entries and conflicts between the task and the knowledge in your messages.",
    ask: " When the task conflicts with the knowledge, or the knowledge has a gap that matters, ask a human before you go on.",
    auto: " Record decisions and facts that come up during the task with knowledge_propose on your own, without asking first.",
  };
  return `${intro}${proactivity[knowledge.proactivity]}${approvedRulesNote(knowledge)}`;
}

/** Note to the CLI: folder structure, commit trailer, hello-orca tools and that nothing is pushed. */
export function orcaNote(job: AssignJobMessage): string {
  const lines = ["Notes from hello-orca:"];
  if (job.repositories.length === 0) {
    lines.push(`- You are working in ${jobWorkDir(job.jobNumber)}. No repository is linked to the job.`);
  } else if (job.repositories.length === 1) {
    const [only] = job.repositories;
    lines.push(`- You are working in the git worktree of the repository "${only?.alias ?? ""}" on the branch "${localBranchOf(job)}".`);
  } else {
    lines.push(`- The working directory contains one git worktree directory per repository, all on the branch "${localBranchOf(job)}":`);
    for (const repository of job.repositories) {
      lines.push(`  - ${repository.alias}/`);
    }
  }
  if (job.baseBranches !== undefined && job.baseBranches.length > 0) {
    const others = otherBaseBranches(job);
    lines.push(
      others.length > 0
        ? `- Your branch already contains the results of the predecessor jobs (branches: ${others.join(", ")}).`
        : "- Your branch already contains the results of the predecessor jobs.",
    );
  }
  lines.push(`- Talking to humans: ${mcpToolName("post_message")} writes into this task's thread, ${mcpToolName("post_image")} shows an image there. ${mcpToolName("ask_human")} asks a question and waits for the answer; for a decision give 2 to 4 options and the one you recommend.`);
  lines.push(
    "- Humans read your messages and your last answer in the chat. Write briefly: first the result in one sentence (e.g. \"PR 116 is conflict-free, tests green.\"), then at most a few points as a list; do not repeat the task. Markdown is rendered: commands, paths, branches and file names in `backticks`, longer code in ```-blocks with a language. Reply in the language the user writes in.",
  );
  lines.push(`- Humans can write in this thread while you work, and you are not notified. After each larger step and before you finish, read new messages with ${mcpToolName("read_messages")} (scope "thread"), answer questions and take new instructions into account.`);
  if (job.coordinator !== true) {
    lines.push(`- ${mcpToolName("request_job")} assigns a task to another team or agent of the project as its own job. Use it only if you really need another team for a subtask.`);
    lines.push(`- If you cannot do your task (something it builds on is missing or not merged, an access or input is not there), call ${mcpToolName("report_blocked")} with the reason instead of just saying so: otherwise the job counts as successful and the following steps start.`);
  }
  const harness = harnessOf(job);
  if (harness.scratchpad) {
    lines.push(`- Files: the project's shared file storage for agents and humans (drafts, images, interim results), used with ${mcpToolName("write_file")}, ${mcpToolName("read_file")}, ${mcpToolName("list_files")} and ${mcpToolName("delete_file")}. Only put there what others should see; code belongs in the repository.`);
  }
  if (harness.scratchpad) {
    lines.push(referencesNote(job));
  }
  lines.push(knowledgeNote(job));
  if (harness.board) {
    lines.push(`- Boards: the project's shared canvases (by topic). Read and view them whenever it helps (${mcpToolName("board_read")}, ${mcpToolName("board_view")}). Change a board (${mcpToolName("board_edit")}, ${mcpToolName("board_create")}) only when a human explicitly asks for it (e.g. "put it on the board"); otherwise ask with ${mcpToolName("ask_human")} first, and never put the same image on a board twice.${harness.scratchpad ? " Images go into Files first, then onto the board with add_image." : ""}`);
  }
  if (harness.browser) {
    lines.push(`- Built-in browser: mcp__${BROWSER_MCP_SERVER}__* control a headless Chromium in your container. A server you start there in the background (e.g. \`npx vite --host 127.0.0.1 --port 5173 &\`) is reachable at http://localhost:<port> or http://127.0.0.1:<port>, not under the container's IP or hostname; other private addresses are blocked. A single browser call ends after 5 minutes, so play longer flows in several short scripts. What you leave running is ended with the job. To end a server earlier use its PID (\`$!\`), never a search over command lines: your own command line contains this task and would match. Give no file name for a screenshot or an absolute path in ${browserOutputDir(job.jobNumber)}: a relative one ends up in the repository. To resize or combine images use \`sharp\` (Node) or Python 3 with Pillow; \`cwebp\` is there too. Install further Python packages into a virtual environment outside the repository (\`python3 -m venv --system-site-packages /tmp/venv\`).`);
  }
  if (harness.mcpServers.length > 0) {
    lines.push(`- Further MCP servers of this project: ${harness.mcpServers.map((server) => `mcp__${server.name}__*`).join(", ")}. Use them if the task requires it.`);
  }
  if (harness.env.length > 0) {
    lines.push(`- The project's environment variables are set: ${harness.env.map((variable) => variable.name).join(", ")}. Their values are confidential: never write them into the chat, files or commits.`);
  }
  if (job.coordinator === true && harness.memoryEnabled === true) {
    lines.push(`- Project memory: ${mcpToolName("memory_write")} replaces the whole text (at most ${String(MEMORY_MAX_CHARS)} characters). Briefly record in it what every job should know about the project (decisions, conventions, pitfalls, commands); read the current state in the "Project memory" section above, and delete what is outdated.`);
  }
  lines.push(
    job.capability === "codex"
      ? "- You have web search: look on the web if you need current information or documentation."
      : `- Further tools as in Claude Code: web search and fetching web pages (WebSearch, WebFetch), subagents for subtasks (Agent) and a task list (TodoWrite).${job.permissions.mode === "full" || job.permissions.mode === "edit" || job.coordinator === true ? " Also the shell (Bash): install dependencies, start servers, run tests and scripts." : ""}`,
  );
  if (job.coordinator === true) {
    lines.push(
      "- You are the coordinator. What you change in the working directory is not adopted by hello-orca: there is no commit and no pull request. Propose code changes as a plan; do not push and do not open or merge a pull request yourself.",
    );
  } else if (job.permissions.mode === "read_only") {
    lines.push("- You have read access only: do not change any files and do not commit anything. hello-orca creates no commit and no pull request for this task.");
  } else {
    lines.push(`- Commit your changes. Every commit should contain the line "${job.commitTrailer}" as a trailer.`);
    lines.push(`- Stay on this branch: do not create a branch of your own and do not switch. Do not push and do not open a pull request. hello-orca publishes your commits after your run as "${job.branch}" and creates or updates the pull request for it; other tasks of the same plan end up in the same pull request.`);
    lines.push("- If you changed nothing (e.g. on a pure check), commit nothing.");
  }
  return lines.join("\n");
}

/** The non-empty prompt sections, trimmed. */
function filledSections(sections: readonly (string | undefined)[]): string[] {
  return sections.map((section) => section?.trim() ?? "").filter((section) => section !== "");
}

/** What a resumed conversation cannot know yet: this job's number, folder, branch and commit trailer, and the current rules. */
export function resumeNote(job: AssignJobMessage): string {
  const lines = [
    "Notes from hello-orca:",
    `- This is job #${String(job.jobNumber)} now. You are working in ${workingDirectory(job)}.`,
  ];
  if (job.repositories.length > 0) {
    lines.push(`- Your branch is "${localBranchOf(job)}".`);
  }
  if (job.coordinator !== true && job.permissions.mode !== "read_only") {
    lines.push(`- Every commit should contain the line "${job.commitTrailer}" as a trailer.`);
  }
  lines.push("- Your role and the notes from hello-orca at the start of this conversation still apply.");
  return `${lines.join("\n")}${job.knowledge === undefined ? "" : approvedRulesNote(job.knowledge)}`;
}

/**
 * Prompt of the CLI (FR-JOB-05). A fresh conversation gets everything: team prompt, project state, agent prompt, task,
 * handover from the earlier run, project memory and the hello-orca note. A resumed one (`resumed`: the CLI's session was
 * actually restored) already has its role if it is unchanged (`resumeSameRole`): then task, project state and a short note
 * are enough. With another role it gets the full prompt, without the handover it has seen itself.
 */
export function buildPrompt(job: AssignJobMessage, { resumed = false }: { readonly resumed?: boolean } = {}): string {
  const { team, status, agent, instruction, handover } = job.prompt;
  if (resumed && harnessOf(job).resumeSameRole === true) {
    return filledSections([instruction, status, resumeNote(job)]).join("\n\n");
  }
  const sections = filledSections([team, status, agent, instruction, resumed ? undefined : handover]);
  const memory = harnessOf(job).memory;
  if (memory !== undefined && memory.trim() !== "") {
    sections.push(`Project memory (notes about this project, maintained by humans and the coordinator):\n${memory.trim()}`);
  }
  sections.push(orcaNote(job));
  return sections.join("\n\n");
}

/**
 * Arguments for `claude` in headless mode. Only the hello-orca MCP server (file `mcpConfigPath`) and the browser (JSON string)
 * are loaded (`--strict-mcp-config`); their tools are allowed without asking, plus depending on the mode the approved commands (`claudePermissionArgs`). The prompt comes
 * after `--` so that a prompt beginning with `-` is not read as an option. There is no shell string: every
 * element is its own argument.
 */
/** `--model <name>` for Claude if the agent specifies a model; otherwise nothing (CLI default model). */
export function claudeModelArgs(job: Pick<AssignJobMessage, "model">): string[] {
  return job.model === undefined ? [] : ["--model", job.model];
}

/** `--effort <level>` if the agent sets one and the endpoint takes it (`effortOf`). */
export function claudeEffortArgs(job: Pick<AssignJobMessage, "effort" | "provider">): string[] {
  const effort = effortOf(job);
  return effort === undefined ? [] : ["--effort", effort];
}

/** Above this, `BASH_MAX_OUTPUT_LENGTH` alone no longer raises what Claude receives inline. */
const CLAUDE_DEFAULT_INLINE_CHARS = 30_000;
/** Upper clamp of Claude Code's `bashOutputMaxChars` setting. */
const CLAUDE_MAX_INLINE_CHARS = 128_000;

/**
 * "Token saver" plugin: a limit above Claude Code's default inline ceiling needs the `bashOutputMaxChars` setting, which
 * then replaces the environment variable.
 */
export function claudeEconomyArgs(job: Pick<AssignJobMessage, "harness">): string[] {
  const chars = harnessOf(job).economy?.maxOutputChars ?? null;
  return chars === null || chars <= CLAUDE_DEFAULT_INLINE_CHARS ? [] : ["--settings", JSON.stringify({ bashOutputMaxChars: Math.min(chars, CLAUDE_MAX_INLINE_CHARS) })];
}

/**
 * "Token saver" plugin for Claude Code: output beyond the limit goes to a file the agent can read (it gets a preview and
 * the path), the conversation is compacted at the given size, and subagents without a model of their own use the given
 * one. The subagent model only applies where Claude's model names exist (host login, Anthropic API) and not for an agent
 * that already runs on Haiku.
 */
export function claudeEconomyEnv(job: Pick<AssignJobMessage, "harness" | "provider" | "model">): Record<string, string> {
  const economy = harnessOf(job).economy;
  if (economy === undefined) {
    return {};
  }
  const claudeModels = job.provider === undefined || job.provider.kind === "anthropic";
  const subagentModel = claudeModels && job.model?.includes("haiku") !== true ? economy.subagentModel : null;
  return {
    ...(economy.maxOutputChars === null ? {} : { BASH_MAX_OUTPUT_LENGTH: String(economy.maxOutputChars) }),
    ...(economy.compactAtTokens === null ? {} : { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(economy.compactAtTokens) }),
    ...(subagentModel === null ? {} : { CLAUDE_CODE_SUBAGENT_MODEL: subagentModel }),
  };
}

function disallowedToolsArgs(job: PermissionContext): string[] {
  const denied = claudeDisallowedTools(job);
  return denied.length === 0 ? [] : ["--disallowedTools", ...denied];
}

/** Further details for a run of the CLI: resume session and a different prompt (repair round). */
export interface LaunchOptions {
  /** Session of the CLI that the run resumes; the server names the predecessor job's, the host its own for repair rounds. */
  readonly resumeSessionId?: string | undefined;
  /** Prompt instead of the usual one (repair round after a red verify command). */
  readonly prompt?: string | undefined;
  /** Egress proxy of the runner (network allowlist); the built-in browser then goes through it. */
  readonly proxyUrl?: string | undefined;
}

export function claudeArgv(job: AssignJobMessage, mcpConfigPath: string, options: LaunchOptions = {}): string[] {
  const extra = extraMcpConfigText(job, options.proxyUrl);
  const harness = harnessOf(job);
  return [
    "claude",
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    String(job.limits.maxTurns),
    ...claudeModelArgs(job),
    ...claudeEffortArgs(job),
    ...claudeEconomyArgs(job),
    ...claudePermissionArgs(job),
    ...(options.resumeSessionId === undefined ? [] : ["--resume", options.resumeSessionId]),
    ...(harness.maxCostUsd === undefined ? [] : ["--max-budget-usd", String(harness.maxCostUsd)]),
    "--mcp-config",
    mcpConfigPath,
    ...(extra === undefined ? [] : [extra]),
    "--strict-mcp-config",
    ...disallowedToolsArgs(job),
    "--allowedTools",
    ...claudeAllowedTools(job),
    "--",
    options.prompt ?? buildPrompt(job, { resumed: options.resumeSessionId !== undefined }),
  ];
}

/**
 * Starts a command as its own process group (`setsid -w`, waits and returns the command's exit code). The group's PID
 * ends up in `pidFile` so that time limit and cancellation can end the whole group.
 */
export function launchArgv(pidFile: string, command: readonly string[]): string[] {
  return ["setsid", "-w", "sh", "-c", LAUNCH_SCRIPT, pidFile, ...command];
}

/** Sends `signal` (e.g. `TERM`, `KILL`) to the process group from `pidFile`. */
export function signalArgv(pidFile: string, signal: "TERM" | "KILL"): string[] {
  return ["sh", "-c", SIGNAL_SCRIPT, pidFile, signal];
}

/** Ends what is still running in the working folder `path` (e.g. a dev server the agent left behind). */
export function endLeftoversArgv(path: string): string[] {
  return ["sh", "-c", END_LEFTOVERS_SCRIPT, path];
}

export function mkdirArgv(path: string): string[] {
  return ["mkdir", "-p", path];
}

export function removeTreeArgv(path: string): string[] {
  return ["rm", "-rf", "--", path];
}

/** Git in the agent's container without interactive prompts. There are no credentials there; `origin` is the mirror under /orca/mirror. */
function gitArgv(repo: string, args: readonly string[]): string[] {
  return ["env", "GIT_TERMINAL_PROMPT=0", "git", "-C", repo, ...args];
}

export function pruneArgv(repo: string): string[] {
  return ["git", "-C", repo, "worktree", "prune"];
}

/** Fetches `origin` of the clone in the agent container. `origin` is the mirror; the git sidecar updates it beforehand (`mirrorSyncArgv`). */
export function fetchArgv(repo: string): string[] {
  return gitArgv(repo, ["fetch", "origin"]);
}

/** Fetches a single branch from the mirror (updates `origin/<branch>`), e.g. before merging parallel jobs. */
export function fetchBranchArgv(repo: string, branch: string): string[] {
  return gitArgv(repo, ["fetch", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`]);
}

/**
 * Worktree on the local branch `localBranch` (`-B` resets an orphaned branch of the same name) from
 * `origin/<startBranch>`: the job's published branch if it already exists, otherwise the default branch.
 */
export function worktreeAddArgv(repo: string, localBranch: string, path: string, startBranch: string): string[] {
  return ["git", "-C", repo, "worktree", "add", "-B", localBranch, path, `origin/${startBranch}`];
}

/**
 * Local branch of the worktree: always `orca/job-<n>`. Several jobs of the same plan publish to the same branch;
 * git allows a branch in only one worktree, so every job works locally on its own.
 */
export function localBranchOf(job: Pick<AssignJobMessage, "jobNumber">): string {
  return jobBranchName(job.jobNumber);
}

/** Predecessors' branches that must be merged: without the job's own branch (shared branch of a plan). */
export function otherBaseBranches(job: Pick<AssignJobMessage, "baseBranches" | "branch">): string[] {
  return (job.baseBranches ?? []).filter((branch) => branch !== job.branch);
}

/** The commit the worktree is on (`git rev-parse HEAD`). */
export function headArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "rev-parse", "HEAD"];
}

/** A complete commit hash as `git rev-parse HEAD` outputs it. */
export const CommitHash = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

/** Checks whether `origin/<branch>` exists in the repository (exit code 0); after the fetch, without output. */
export function remoteBranchExistsArgv(repo: string, branch: string): string[] {
  return ["git", "-C", repo, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`];
}

/** Merges a predecessor job's branch (`origin/<branch>`) into the worktree; the commit identity comes from the git configuration in the container, as with `commitArgv`. */
export function mergeBaseBranchArgv(worktree: string, branch: string): string[] {
  return ["git", "-C", worktree, "merge", "--no-edit", `origin/${branch}`];
}

export function mergeAbortArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "merge", "--abort"];
}

export function worktreeRemoveArgv(repo: string, path: string): string[] {
  return ["git", "-C", repo, "worktree", "remove", "--force", path];
}

export function statusArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "status", "--porcelain"];
}

export function addAllArgv(worktree: string): string[] {
  return ["git", "-C", worktree, "add", "-A"];
}

export function commitArgv(worktree: string, subject: string, trailer: string): string[] {
  return ["git", "-C", worktree, "commit", "-m", subject, "-m", trailer];
}

/** Number of commits the job contributed itself: from its start point (`start`, a commit hash) to `HEAD`. */
export function ownCommitCountArgv(worktree: string, start: string): string[] {
  return ["git", "-C", worktree, "rev-list", "--count", `${start}..HEAD`];
}

// --- Git sidecar commands (`orca-git`, see images/runner/orca-git.sh) ---------------------------------------------------
// Everything with credentials runs there, never in the agent's container. The lists are the arguments of `orca-git`.

/** Create or update a repository's mirror in the sidecar (clone/fetch from the real URL, with credentials). */
export function mirrorSyncArgv(alias: string, url: string, defaultBranch: string): string[] {
  return ["mirror-sync", alias, url, defaultBranch];
}

/**
 * Publishes `HEAD` of job `jobNumber`'s worktree as `<branch>` to the repository's URL. The sidecar first fetches the
 * commit into its own mirror and pushes from there hardened to the explicit URL; a git command with credentials
 * never runs in a repository the agent can modify. `HEAD` instead of the local branch name: if the agent worked on a branch
 * of its own despite the note, its commits still end up in the job's branch.
 */
export function pushArgv(jobNumber: number, alias: string, url: string, branch: string): string[] {
  return ["push", String(jobNumber), alias, url, branch];
}

/** Short form of the project in rescue branches: job numbers are only unique within a project. */
export function rescueKey(projectId: string): string {
  return projectId.slice(0, 8).toLowerCase();
}

/** Branch with the work a job had on a runner that was removed before the job published it (see `orca-git rescue`). */
export function rescueBranchName(projectId: string, jobNumber: number): string {
  return `orca/rescue/${rescueKey(projectId)}/job-${String(jobNumber)}`;
}

/** Pushes all unpublished work on the runner's volumes for one repository, before the volumes are removed. */
export function rescueArgv(alias: string, url: string, projectId: string): string[] {
  return ["rescue", alias, url, rescueKey(projectId)];
}

/** Remembers in the clone that the job's `HEAD` needs no rescue. */
export function markPublishedArgv(worktree: string, jobNumber: number): string[] {
  return ["git", "-C", worktree, "update-ref", `refs/orca/published/job-${String(jobNumber)}`, "HEAD"];
}

/** Ref in the clone that holds the work of a job's earlier run which was not published (usage limit, failure, …). */
export function wipRef(jobNumber: number): string {
  return `refs/orca/wip/job-${String(jobNumber)}`;
}

/** Is there a worktree of an earlier run? */
export function worktreeExistsArgv(worktree: string): string[] {
  return ["test", "-e", `${worktree}/.git`];
}

/** Commits what an interrupted run left uncommitted; the repository's hooks must not stop it. */
export function wipCommitArgv(worktree: string, trailer: string): string[] {
  return ["git", "-C", worktree, "commit", "--no-verify", "-m", "WIP: uncommitted work of an interrupted run", "-m", trailer];
}

export function saveWipArgv(worktree: string, jobNumber: number): string[] {
  return ["git", "-C", worktree, "update-ref", wipRef(jobNumber), "HEAD"];
}

export function wipExistsArgv(repo: string, jobNumber: number): string[] {
  return ["git", "-C", repo, "rev-parse", "--verify", "--quiet", wipRef(jobNumber)];
}

export function mergeWipArgv(worktree: string, jobNumber: number): string[] {
  return ["git", "-C", worktree, "merge", "--no-edit", wipRef(jobNumber)];
}

export function dropWipArgv(worktree: string, jobNumber: number): string[] {
  return ["git", "-C", worktree, "update-ref", "-d", wipRef(jobNumber)];
}

/** Rejected push because `origin/<branch>` has moved on in the meantime (parallel job of the same plan). */
export function isPushRejected(stderr: string): boolean {
  return /\[rejected\]|non-fast-forward|fetch first|failed to push some refs/i.test(stderr);
}

/**
 * `[HOST/]OWNER/REPO` for `gh --repo`, derived from the git URL (`https://github.com/o/r(.git)`, `git@github.com:o/r(.git)`,
 * `ssh://git@github.com/o/r(.git)`). For github.com without host. `undefined` if the URL does not have exactly `owner/repo`.
 */
export function ghRepoOf(remoteUrl: string): string | undefined {
  const base = webBaseOf(remoteUrl);
  if (base === undefined) {
    return undefined;
  }
  const url = new URL(base);
  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  if (segments.length !== 2 || !segments.every((segment) => /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(segment))) {
    return undefined;
  }
  const slug = segments.join("/");
  return url.hostname === "github.com" ? slug : `${url.host}/${slug}`;
}

/** Checks whether `gh` is signed in in the sidecar (exit code 0). */
export function ghAuthArgv(): string[] {
  return ["gh", "auth", "status"];
}

/** Open PRs of the repository `repo` (`OWNER/REPO`) with `<branch>` as head (`gh pr list --head`); at most one, as JSON. */
export function openPrOfBranchArgv(repo: string, branch: string): string[] {
  return ["gh", "pr", "list", "--repo", repo, "--head", branch, "--state", "open", "--json", "url", "--limit", "1"];
}

/** Response of `openPrOfBranchArgv`. */
export const GhOpenPrList = z.array(z.object({ url: z.string().regex(/^https:\/\/github\.com\/[^\s]+\/pull\/\d+$/).max(500) })).max(1);

export function prCreateArgv(repo: string, branch: string, base: string, title: string, body: string): string[] {
  return ["gh", "pr", "create", "--repo", repo, "--head", branch, "--base", base, "--title", title, "--body", body];
}

/** The URL of a pull request on GitHub as `gh pr create` outputs it. */
export const GithubPullRequestUrl = z.string().regex(/^https:\/\/github\.com\/[^\s]+\/pull\/\d+$/);

/** Reads the PR URL from the output of `gh pr create` (last line with an https address). */
export function parsePullRequestUrl(stdout: string): string | undefined {
  const line = stdout
    .split("\n")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("https://"))
    .pop();
  const parsed = GithubPullRequestUrl.safeParse(line);
  return parsed.success ? parsed.data : undefined;
}

/** Number from the output of a command (e.g. `git rev-list --count`). */
export const CountOutput = z
  .string()
  .trim()
  .regex(/^\d+$/)
  .transform((value) => Number(value));

const SCP_LIKE_REMOTE = /^(?:[^@/\s]+@)?(?<host>[^:/\s]+):(?!\/\/)(?<path>[^\s]+)$/;

/**
 * Web address of a repository from its git URL: `https://host/owner/repo`, `ssh://git@host/owner/repo.git` and
 * the scp-like form `git@host:owner/repo.git` all yield `https://host/owner/repo`. Other forms: `undefined`.
 */
export function webBaseOf(remoteUrl: string): string | undefined {
  let host: string;
  let path: string;
  if (remoteUrl.startsWith("https://") || remoteUrl.startsWith("ssh://")) {
    if (!URL.canParse(remoteUrl)) {
      return undefined;
    }
    const url = new URL(remoteUrl);
    // With ssh the port is the SSH port, not the web's; with https it is kept.
    host = url.protocol === "https:" ? url.host : url.hostname;
    path = url.pathname;
  } else {
    const match = SCP_LIKE_REMOTE.exec(remoteUrl);
    const scpHost = match?.groups?.["host"];
    const scpPath = match?.groups?.["path"];
    if (scpHost === undefined || scpPath === undefined) {
      return undefined;
    }
    host = scpHost;
    path = scpPath.startsWith("/") ? scpPath : `/${scpPath}`;
  }
  const cleaned = path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  if (host === "" || cleaned.split("/").filter((segment) => segment !== "").length < 2) {
    return undefined;
  }
  return `https://${host}/${cleaned}`;
}

/**
 * Link for comparing a branch with the default branch, without a PR (FR-MERGE-01). GitLab gets the address for
 * a new merge request, GitHub and Gitea/Forgejo the comparison page.
 */
export function compareUrlFor(remoteUrl: string, defaultBranch: string, branch: string): string | undefined {
  const base = webBaseOf(remoteUrl);
  if (base === undefined) {
    return undefined;
  }
  const host = new URL(base).hostname;
  if (host.includes("gitlab")) {
    const params = new URLSearchParams({ "merge_request[source_branch]": branch, "merge_request[target_branch]": defaultBranch });
    return `${base}/-/merge_requests/new?${params.toString()}`;
  }
  const range = `${encodeURI(defaultBranch)}...${encodeURI(branch)}`;
  return host === "github.com" ? `${base}/compare/${range}?expand=1` : `${base}/compare/${range}`;
}

/** Is the repository on GitHub (hello-orca creates a PR there with `gh`)? */
export function isGithubRemote(repository: RepositorySpec): boolean {
  const base = webBaseOf(repository.url);
  return base !== undefined && new URL(base).hostname === "github.com";
}
