import type { AssignJobMessage } from "@orca/protocol";
import {
  BROWSER_MCP_COMMAND,
  BROWSER_MCP_SERVER,
  browserMcpArgs,
  customMcpServers,
  harnessOf,
  toolGroupsOf,
  type ToolGroup,
  BROWSER_TOOL_TIMEOUT_MS,
  MCP_TOOL_TIMEOUT_MS,
  ORCA_MCP_ENTRY,
  ORCA_MCP_SERVER,
  PROJECT_ROOT,
  workingDirectory,
} from "./job-plan.js";
import { CONTAINER_FILES_DIR } from "./file-bridge.js";
import { codexProviderArgs, codexWebSearchAvailable, effortOf } from "./provider-plan.js";

// Arguments for `codex exec` (Codex CLI 0.174.0, checked with `codex exec --help` and the trial run in
// `apps/host/test/codex-plan.test.ts`). As with Claude there is no shell string: every element is one argument.

/** Switches of the Codex sandbox for `codex exec --sandbox` (only the modes that run without an approval prompt). */
export type CodexSandbox = "read-only" | "workspace-write";

/**
 * Sandbox and approvals per mode:
 * - Coordinator: like `full` (`--dangerously-bypass-approvals-and-sandbox`) so that it can run commands, install dependencies
 *   and take screenshots in the isolated runner. It stays `read_only`: hello-orca commits nothing.
 * - `read_only`: sandbox `read-only`, no write access.
 * - `edit`: sandbox `workspace-write` (writes only in the working directory and in `--add-dir`) with network so that
 *   commands in the sandbox can load dependencies.
 * - `edit_and_run`: not supported by Codex (Codex has no command prefixes per run); the host rejects the job,
 *   the server prevents the setting for Codex agents.
 * - `full`: `--dangerously-bypass-approvals-and-sandbox`; only in isolated runners.
 */
export function codexPermissionArgs(job: AssignJobMessage): string[] {
  const { permissions } = job;
  if (job.coordinator === true) {
    return ["--dangerously-bypass-approvals-and-sandbox"];
  }
  switch (permissions.mode) {
    case "read_only":
      return ["--sandbox", "read-only"];
    case "edit":
      return ["--sandbox", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", ...gitDirectoryArgs(job)];
    case "edit_and_run":
      throw new Error("The mode \"Change files and run approved commands\" is not supported for Codex.");
    case "full":
      return ["--dangerously-bypass-approvals-and-sandbox"];
  }
}

/**
 * Web search of Codex in every mode (`web_search="live"`, values per Codex CLI 0.174.0: disabled, cached, indexed, live).
 * It changes nothing in the repository and corresponds to WebSearch in Claude.
 */
export const CODEX_WEB_SEARCH_ARGS: readonly string[] = ["-c", 'web_search="live"'];

/** Web search off: for compatible endpoints, which usually do not offer OpenAI's hosted search tool. */
export const CODEX_NO_WEB_SEARCH_ARGS: readonly string[] = ["-c", 'web_search="disabled"'];

/** `--add-dir` for the `.git` of every repository so that commits in the worktree are possible in the sandbox. */
export function gitDirectoryArgs(job: Pick<AssignJobMessage, "repositories">): string[] {
  return job.repositories.flatMap((repository) => ["--add-dir", `${PROJECT_ROOT}/${repository.alias}/.git`]);
}

/** A TOML value for `codex -c key=value`: strings as a JSON string (valid TOML for these inputs). */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Overrides (`-c`) with which Codex starts the hello-orca MCP server: the same server as with Claude, with the job's socket
 * in `ORCA_MCP_SOCKET` and the staging folder of Files in `ORCA_MCP_FILES_DIR`. `tool_timeout_sec` gives a question to a human the same time as with Claude.
 * `default_tools_approval_mode="approve"` approves the hello-orca tools: with `approval_policy="never"` Codex otherwise rejects
 * every call because it would need an approval (checked with Codex CLI 0.174.0; values auto, prompt, writes, approve).
 */
export function codexMcpOverrides(socketPath: string, groups?: readonly ToolGroup[], jobNumber?: number): string[] {
  const server = `mcp_servers.${ORCA_MCP_SERVER}`;
  return [
    "-c",
    `${server}.command=${tomlString("node")}`,
    "-c",
    `${server}.args=[${tomlString(ORCA_MCP_ENTRY)}]`,
    "-c",
    `${server}.env={ORCA_MCP_SOCKET=${tomlString(socketPath)},ORCA_MCP_FILES_DIR=${tomlString(CONTAINER_FILES_DIR)}${groups === undefined ? "" : `,ORCA_MCP_GROUPS=${tomlString(groups.join(","))}`}${jobNumber === undefined ? "" : `,ORCA_MCP_JOB=${tomlString(String(jobNumber))}`}}`,
    "-c",
    `${server}.tool_timeout_sec=${String(Math.ceil(MCP_TOOL_TIMEOUT_MS / 1000))}`,
    "-c",
    `${server}.default_tools_approval_mode="approve"`,
  ];
}

/**
 * Overrides (`-c`) for the built-in browser (Playwright MCP, see `browserMcpArgs`). As with the hello-orca server
 * its tools are approved without a prompt.
 */
export function codexBrowserOverrides(jobNumber: number, proxyUrl?: string): string[] {
  const server = `mcp_servers.${BROWSER_MCP_SERVER}`;
  const args = browserMcpArgs(jobNumber, proxyUrl).map(tomlString).join(", ");
  return [
    "-c",
    `${server}.command=${tomlString(BROWSER_MCP_COMMAND)}`,
    "-c",
    `${server}.args=[${args}]`,
    "-c",
    `${server}.tool_timeout_sec=${String(Math.ceil(BROWSER_TOOL_TIMEOUT_MS / 1000))}`,
    "-c",
    `${server}.default_tools_approval_mode="approve"`,
  ];
}

/** Overrides (`-c`) for the project's own MCP servers ("Custom MCP servers" plugin); their tools are approved. */
export function codexCustomServerOverrides(job: Pick<AssignJobMessage, "harness">): string[] {
  return customMcpServers(job).flatMap((entry) => {
    const server = `mcp_servers.${entry.name}`;
    const env = Object.entries(entry.env)
      .map(([key, value]) => `${key}=${tomlString(value)}`)
      .join(",");
    return [
      "-c",
      `${server}.command=${tomlString(entry.command)}`,
      "-c",
      `${server}.args=[${entry.args.map(tomlString).join(", ")}]`,
      ...(env === "" ? [] : ["-c", `${server}.env={${env}}`]),
      "-c",
      `${server}.default_tools_approval_mode="approve"`,
    ];
  });
}

/** `--model <name>` for Codex, when the agent specifies a model; otherwise nothing (CLI default model). */
export function codexModelArgs(job: Pick<AssignJobMessage, "model">): string[] {
  return job.model === undefined ? [] : ["--model", job.model];
}

/** `-c model_reasoning_effort` if the agent sets one and the endpoint takes it (`effortOf`). */
export function codexEffortArgs(job: Pick<AssignJobMessage, "effort" | "provider">): string[] {
  const effort = effortOf(job);
  return effort === undefined ? [] : ["-c", `model_reasoning_effort=${tomlString(effort)}`];
}

/** Rough size of a token, to translate the output limit in characters into Codex's limit in tokens. */
const CHARS_PER_TOKEN = 4;

/** "Token saver" plugin for Codex: limit of a tool's output and the size at which the conversation is compacted. */
export function codexEconomyArgs(job: Pick<AssignJobMessage, "harness">): string[] {
  const economy = harnessOf(job).economy;
  const chars = economy?.maxOutputChars ?? null;
  const compact = economy?.compactAtTokens ?? null;
  return [
    ...(chars === null ? [] : ["-c", `tool_output_token_limit=${String(Math.floor(chars / CHARS_PER_TOKEN))}`]),
    ...(compact === null ? [] : ["-c", `model_auto_compact_token_limit=${String(compact)}`]),
  ];
}

/**
 * Arguments for `codex exec`. `--json` delivers the events as JSONL, `--cd` sets the working directory, the
 * approvals are never interactive (`approval_policy="never"`). The prompt comes after `--`.
 */
export function codexArgv(job: AssignJobMessage, prompt: string, socketPath: string, proxyUrl?: string, resumeSessionId?: string): string[] {
  return [
    "codex",
    "exec",
    "--json",
    "--cd",
    workingDirectory(job),
    ...codexModelArgs(job),
    ...codexEffortArgs(job),
    ...codexEconomyArgs(job),
    ...codexPermissionArgs(job),
    ...(codexWebSearchAvailable(job) ? CODEX_WEB_SEARCH_ARGS : CODEX_NO_WEB_SEARCH_ARGS),
    ...codexProviderArgs(job.provider),
    "-c",
    `approval_policy=${tomlString("never")}`,
    ...codexMcpOverrides(socketPath, toolGroupsOf(job), job.jobNumber),
    ...(harnessOf(job).browser ? codexBrowserOverrides(job.jobNumber, proxyUrl) : []),
    ...codexCustomServerOverrides(job),
    // `codex exec resume <id> <prompt>`: all options above belong to `exec` and must stand before the subcommand.
    ...(resumeSessionId === undefined ? [] : ["resume", resumeSessionId]),
    "--",
    prompt,
  ];
}
