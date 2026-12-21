import type { AssignJobMessage, JobOutputChunk } from "@orca/protocol";
import { codexArgv } from "./codex-plan.js";
import { claudeSessionCopyArgv, codexSessionCheckArgv } from "./harness-plan.js";
import { codexStderrOutput, createCodexParser, type CodexLineParser } from "./codex-stream.js";
import type { AgentPaths } from "./job-executor.js";
import { buildPrompt, claudeArgv, claudeEconomyEnv, claudeEnv, type LaunchOptions, projectEnv } from "./job-plan.js";
import { withClaudeToken } from "./login-sync.js";
import { claudeProviderEnv, codexProviderEnv } from "./provider-plan.js";
import { errorOutput, type FinalResult, type ParsedLine, parseStreamLine } from "./stream-json.js";

// An interface for the CLIs that hello-orca starts in the runner (FR-JOB-05). The executor only knows this adapter: start,
// evaluation of the output, error text. The CLI is chosen by the agent's required capability (`claude` or `codex`).

/** The CLIs that hello-orca knows as an execution. */
export type CliName = "claude" | "codex";

/** What the executor needs to start: argument list (without a shell) and additional environment. */
export interface CliLaunch {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** Result of a run, as far as the adapter forms the error text from it. */
export interface CliRunFacts {
  readonly exitCode: number;
  readonly final: FinalResult | undefined;
  readonly stderrTail: string;
}

/** Evaluation of an output line; Claude and Codex deliver the same format (`ParsedLine`). */
export interface LineParser {
  parseLine(line: string): ParsedLine;
}

export interface CliAdapter {
  readonly name: CliName;
  /** Does the CLI enforce the round limit itself (Claude: `--max-turns`)? Otherwise hello-orca counts the rounds. */
  readonly enforcesTurnLimit: boolean;
  /** Can the CLI resume an earlier session ("Resume session" plugin)? Claude (`--resume`) and Codex (`exec resume`) can. */
  readonly resumesSessions: boolean;
  /** Command in the runner that makes the predecessor's session available for the working folder; prints "ok" if it is there. */
  sessionRestoreArgv(sessionId: string, cwd: string): string[];
  /** Arguments for starting in the container; throws if the agent's mode does not work with this CLI. */
  launch(job: AssignJobMessage, paths: AgentPaths, options?: LaunchOptions): CliLaunch;
  createParser(): LineParser;
  /** A line of standard error output: output entry and whether a usage limit was reported. */
  classifyStderr(line: string): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean; readonly usageLimitResetsAt?: Date };
  /** Error text of the job if the CLI did not end successfully. */
  failure(run: CliRunFacts, maxTurns: number): string;
}

/** Error text for Claude: round limit, error from the result or the exit code with the end of the error output. */
function claudeFailure(run: CliRunFacts, maxTurns: number): string {
  if (run.final?.subtype === "error_max_turns") {
    return `The round limit of ${String(maxTurns)} rounds was reached.`;
  }
  if (run.final?.subtype === "error_max_budget_usd") {
    return "The cost limit per job (\"Costs and tokens\" plugin) was reached.";
  }
  if (run.final?.isError === true) {
    return `Claude reported an error: ${run.final.text ?? (run.final.subtype === "" ? "unknown" : run.final.subtype)}`;
  }
  return `Claude exited with code ${String(run.exitCode)}.${run.stderrTail === "" ? "" : `\n${run.stderrTail}`}`;
}

/** Error text for Codex: error from `turn.failed` or the exit code with the end of the error output. */
function codexFailure(run: CliRunFacts): string {
  if (run.final?.isError === true) {
    return `Codex reported an error: ${run.final.text ?? "unknown"}`;
  }
  return `Codex exited with code ${String(run.exitCode)}.${run.stderrTail === "" ? "" : `\n${run.stderrTail}`}`;
}

export const CLAUDE_ADAPTER: CliAdapter = {
  name: "claude",
  enforcesTurnLimit: true,
  resumesSessions: true,
  sessionRestoreArgv: claudeSessionCopyArgv,
  // With a hello-orca login Claude gets its token from the container at start (CLAUDE_CODE_OAUTH_TOKEN), otherwise the adopted login applies.
  // With a model provider the API key or endpoint applies instead (no login token, which would otherwise take precedence).
  launch: (job, paths, options) => {
    const argv = claudeArgv(job, paths.mcpConfigPath, options);
    return job.provider === undefined
      ? { argv: withClaudeToken(argv), env: { ...claudeEnv(), ...claudeEconomyEnv(job), ...projectEnv(job) } }
      : { argv, env: { ...claudeEnv(), ...claudeEconomyEnv(job), ...projectEnv(job), ...claudeProviderEnv(job) } };
  },
  createParser: () => ({ parseLine: parseStreamLine }),
  classifyStderr: (line) => errorOutput(line),
  failure: claudeFailure,
};

export const CODEX_ADAPTER: CliAdapter = {
  name: "codex",
  enforcesTurnLimit: false,
  resumesSessions: true,
  sessionRestoreArgv: (sessionId) => codexSessionCheckArgv(sessionId),
  launch: (job, paths, options) => ({ argv: codexArgv(job, options?.prompt ?? buildPrompt(job, { resumed: options?.resumeSessionId !== undefined }), paths.socketPath, options?.proxyUrl, options?.resumeSessionId), env: { TZ: "UTC", ...projectEnv(job), ...codexProviderEnv(job.provider) } }),
  createParser: (): CodexLineParser => createCodexParser(),
  classifyStderr: codexStderrOutput,
  failure: (run) => codexFailure(run),
};

/** The adapter for an agent's capability; `undefined` if the host starts no CLI for it. */
export function adapterFor(capability: string): CliAdapter | undefined {
  switch (capability) {
    case "claude":
      return CLAUDE_ADAPTER;
    case "codex":
      return CODEX_ADAPTER;
    default:
      return undefined;
  }
}
