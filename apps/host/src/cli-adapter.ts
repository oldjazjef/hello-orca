import type { AssignJobMessage, JobOutputChunk } from "@orca/protocol";
import { codexArgv } from "./codex-plan.js";
import { codexStderrOutput, createCodexParser, type CodexLineParser } from "./codex-stream.js";
import type { AgentPaths } from "./job-executor.js";
import { buildPrompt, claudeArgv, claudeEnv, type LaunchOptions, projectEnv } from "./job-plan.js";
import { withClaudeToken } from "./login-sync.js";
import { errorOutput, type FinalResult, type ParsedLine, parseStreamLine } from "./stream-json.js";

// Eine Schnittstelle für die CLIs, die hello-orca im Runner startet (FR-JOB-05). Der Executor kennt nur diesen Adapter: Start,
// Auswertung der Ausgabe, Fehlertext. Die CLI wählt die benötigte Capability des Agents (`claude` oder `codex`).

/** Die CLIs, die hello-orca als Ausführung kennt. */
export type CliName = "claude" | "codex";

/** Was der Executor zum Start braucht: Argumentliste (ohne Shell) und zusätzliche Umgebung. */
export interface CliLaunch {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** Ergebnis eines Laufs, soweit der Adapter den Fehlertext daraus bildet. */
export interface CliRunFacts {
  readonly exitCode: number;
  readonly final: FinalResult | undefined;
  readonly stderrTail: string;
}

/** Auswertung einer Zeile der Ausgabe; Claude und Codex liefern dasselbe Format (`ParsedLine`). */
export interface LineParser {
  parseLine(line: string): ParsedLine;
}

export interface CliAdapter {
  readonly name: CliName;
  /** Setzt die CLI das Rundenlimit selbst durch (Claude: `--max-turns`)? Sonst zählt hello-orca die Runden mit. */
  readonly enforcesTurnLimit: boolean;
  /** Kann die CLI eine frühere Sitzung fortsetzen (Plugin «Sitzung fortsetzen»)? Nur Claude. */
  readonly resumesSessions: boolean;
  /** Argumente für den Start im Container; wirft, wenn der Modus des Agents mit dieser CLI nicht geht. */
  launch(job: AssignJobMessage, paths: AgentPaths, options?: LaunchOptions): CliLaunch;
  createParser(): LineParser;
  /** Eine Zeile der Standardfehlerausgabe: Ausgabe-Eintrag und ob ein Nutzungslimit gemeldet wurde. */
  classifyStderr(line: string): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean; readonly usageLimitResetsAt?: Date };
  /** Fehlertext des Jobs, wenn die CLI nicht erfolgreich beendet wurde. */
  failure(run: CliRunFacts, maxTurns: number): string;
}

/** Fehlertext für Claude: Rundenlimit, Fehler aus dem Abschluss oder der Exit-Code mit dem Ende der Fehlerausgabe. */
function claudeFailure(run: CliRunFacts, maxTurns: number): string {
  if (run.final?.subtype === "error_max_turns") {
    return `Das Rundenlimit von ${String(maxTurns)} Runden wurde erreicht.`;
  }
  if (run.final?.subtype === "error_max_budget_usd") {
    return "Die Kostengrenze je Job (Plugin «Kosten und Tokens») wurde erreicht.";
  }
  if (run.final?.isError === true) {
    return `Claude meldete einen Fehler: ${run.final.text ?? (run.final.subtype === "" ? "unbekannt" : run.final.subtype)}`;
  }
  return `Claude beendete sich mit Code ${String(run.exitCode)}.${run.stderrTail === "" ? "" : `\n${run.stderrTail}`}`;
}

/** Fehlertext für Codex: Fehler aus `turn.failed` oder der Exit-Code mit dem Ende der Fehlerausgabe. */
function codexFailure(run: CliRunFacts): string {
  if (run.final?.isError === true) {
    return `Codex meldete einen Fehler: ${run.final.text ?? "unbekannt"}`;
  }
  return `Codex beendete sich mit Code ${String(run.exitCode)}.${run.stderrTail === "" ? "" : `\n${run.stderrTail}`}`;
}

export const CLAUDE_ADAPTER: CliAdapter = {
  name: "claude",
  enforcesTurnLimit: true,
  resumesSessions: true,
  // Mit hello-orca-Login bekommt Claude sein Token beim Start aus dem Container (CLAUDE_CODE_OAUTH_TOKEN), sonst gilt der übernommene Login.
  launch: (job, paths, options) => ({ argv: withClaudeToken(claudeArgv(job, paths.mcpConfigPath, options)), env: { ...claudeEnv(), ...projectEnv(job) } }),
  createParser: () => ({ parseLine: parseStreamLine }),
  classifyStderr: (line) => errorOutput(line),
  failure: claudeFailure,
};

export const CODEX_ADAPTER: CliAdapter = {
  name: "codex",
  enforcesTurnLimit: false,
  resumesSessions: false,
  launch: (job, paths, options) => ({ argv: codexArgv(job, options?.prompt ?? buildPrompt(job), paths.socketPath, options?.proxyUrl), env: { TZ: "UTC", ...projectEnv(job) } }),
  createParser: (): CodexLineParser => createCodexParser(),
  classifyStderr: codexStderrOutput,
  failure: (run) => codexFailure(run),
};

/** Der Adapter für die Capability eines Agents; `undefined`, wenn der Host keine CLI dafür startet. */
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
