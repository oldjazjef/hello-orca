// What a job that continues another one learns about the earlier run. It matters when the CLI session is not resumed
// (another agent, a cold and long conversation, a lost session file): the job then does not start from nothing.

const RESULT_TAIL = 2000;
const ERROR_TAIL = 1000;

export interface EarlierRun {
  readonly number: number;
  readonly status: string;
  /** Final report of the run, otherwise its last output. */
  readonly result: string | null;
  readonly error: string | null;
  /** The new job works on the same branch, so the earlier commits are there. */
  readonly sameBranch: boolean;
}

function tail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `…${trimmed.slice(-max)}` : trimmed;
}

/** The handover section of the prompt. */
export function handoverText(run: EarlierRun): string {
  const parts = [`Earlier run #${String(run.number)}: ${run.status}`];
  if (run.result !== null && run.result.trim() !== "") {
    parts.push(`Its report (end):\n${tail(run.result, RESULT_TAIL)}`);
  }
  if (run.error !== null && run.error.trim() !== "") {
    parts.push(`Its error (end):\n${tail(run.error, ERROR_TAIL)}`);
  }
  if (run.sameBranch) {
    parts.push("Its commits are on your branch.");
  }
  return parts.join("\n\n");
}
