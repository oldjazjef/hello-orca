import type { JobUsage } from "@orca/protocol";
import type { UsageDelta } from "./stream-json.js";

// Pure functions of the harness plugins in the host: verify command, repair round, predecessor session, redacting of
// secrets and consumption. Nothing here executes anything; `DockerJobExecutor` does that.

/**
 * The verify command as an argument list: the time limit is set by `timeout` (exit code 124), the command itself runs in `sh -c`. The
 * command comes from the project's owners and admins and runs in the isolated runner.
 */
export function verifyArgv(command: string, timeoutSec: number): string[] {
  return ["timeout", "--kill-after=10", String(timeoutSec), "sh", "-c", command];
}

/** The prompt of a repair round: the verify command is red; the agent should fix the cause and commit. */
export function repairPrompt(command: string, output: string, round: number, maxRounds: number): string {
  const tail = output.length > 3500 ? `…${output.slice(-3500)}` : output;
  return [
    `The verify command "${command}" failed (repair round ${String(round)} of ${String(maxRounds)}).`,
    "Output (end):",
    "```",
    tail,
    "```",
    "Fix the cause in the code. Do not change the verify command, do not skip tests and do not weaken them. Run the command yourself to check the result, and commit your changes.",
  ].join("\n");
}

/** The directory under which Claude stores the sessions of a working folder: every character except letters and digits becomes `-`. */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** A session ID as Claude assigns it (UUID); only such IDs go into file paths. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,99}$/;

export function isSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

/**
 * Copies the predecessor's session file into the session directory of the new working folder so that `claude --resume` finds it
 * there. Prints "ok" if the file is there. No shell concatenation with user data: ID and path are arguments.
 */
export function claudeSessionCopyArgv(sessionId: string, cwd: string): string[] {
  if (!isSessionId(sessionId)) {
    return ["false"];
  }
  const script =
    'src=$(ls "$HOME"/.claude/projects/*/"$0".jsonl 2>/dev/null | head -n 1); ' +
    '[ -n "$src" ] || exit 1; ' +
    'dst="$HOME/.claude/projects/$1"; mkdir -p "$dst" && { [ "$src" -ef "$dst/$0.jsonl" ] || cp "$src" "$dst/$0.jsonl"; } && echo ok';
  return ["sh", "-c", script, sessionId, claudeProjectDirName(cwd)];
}

/** Replaces secret values in `text` with `***`. Very short values are not redacted (they would destroy the text). */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) {
      result = result.split(secret).join("***");
    }
  }
  return result;
}

/** Sums up the consumption of all runs of a job (first run and repair rounds) and remembers the last session. */
export class UsageTally {
  private cost: number | undefined;
  private input = 0;
  private output = 0;
  private cache = 0;
  private reported = false;
  private session: string | undefined;

  add(run: { readonly usage: UsageDelta | undefined; readonly sessionId: string | undefined }): void {
    if (run.sessionId !== undefined) {
      this.session = run.sessionId;
    }
    if (run.usage === undefined) {
      return;
    }
    this.reported = true;
    this.input += run.usage.inputTokens;
    this.output += run.usage.outputTokens;
    this.cache += run.usage.cacheTokens;
    if (run.usage.costUsd !== undefined) {
      this.cost = (this.cost ?? 0) + run.usage.costUsd;
    }
  }

  /** What belongs in the job's result: consumption (if reported) and session. */
  facts(): { usage?: JobUsage; sessionId?: string } {
    return {
      ...(this.reported ? { usage: { costUsd: this.cost ?? null, inputTokens: this.input, outputTokens: this.output, cacheTokens: this.cache } } : {}),
      ...(this.session === undefined ? {} : { sessionId: this.session }),
    };
  }
}
