import { isActiveJobStatus, type JobStatus } from "@orca/protocol";
import { tail } from "./job-recovery.js";

// Report back: the coordinator hands tasks to agents with `request_job` (e.g. "five image proposals" as a brainstorm
// without a plan). Once every one of those tasks has ended, hello-orca continues the coordinator in the same thread with
// the results, so it can show them to the human and carry the conversation on (e.g. ask where the images should go).
// This holds the pure rules and texts so that they can be tested without a database.

/** Maximum length of one task's result in the coordinator's instruction. */
const RESULT_MAX_LENGTH = 1500;

/** A task the coordinator placed, in its latest attempt. */
export interface ReportedTask {
  readonly number: number;
  readonly agentHandle: string;
  readonly status: JobStatus;
  /** First line of the task (its title for humans). */
  readonly title: string;
  /** Final report of the agent, or its last text output. */
  readonly result: string | null;
  readonly error: string | null;
  /** Is a failure analysis of the coordinator still running for the task? */
  readonly recovering: boolean;
}

/** Whether all tasks have ended: none active, none waiting for a failure analysis, at least one task. */
export function allTasksSettled(tasks: readonly ReportedTask[]): boolean {
  return tasks.length > 0 && tasks.every((task) => !isActiveJobStatus(task.status) && !task.recovering);
}

/** The system message in the thread that becomes the root of the coordinator's continuation. */
export function reportBackRootText(tasks: readonly Pick<ReportedTask, "number">[], next: number, coordinatorHandle: string): string {
  const numbers = tasks.map((task) => `#${String(task.number)}`).join(", ");
  return `Results of ${numbers} are back; @${coordinatorHandle} continues as #${String(next)}.`;
}

/**
 * Task of the coordinator's continuation: what each task delivered, then how to carry on. The thread's latest messages are
 * included, so the coordinator knows what the human asked for even without the earlier session.
 */
export function reportBackInstruction(input: {
  readonly number: number;
  readonly instruction: string;
  readonly tasks: readonly ReportedTask[];
  readonly recentMessages: readonly string[];
}): string {
  const lines = [
    `The tasks you placed in job #${String(input.number)} have ended. Their results:`,
    "",
  ];
  for (const task of input.tasks) {
    lines.push(`### #${String(task.number)} @${task.agentHandle}: ${task.title} (${task.status})`);
    const result = task.result?.trim() ?? "";
    if (result !== "") {
      lines.push(tail(result, RESULT_MAX_LENGTH));
    }
    if (task.status === "failed" && task.error !== null && task.error.trim() !== "") {
      lines.push(`Error: ${tail(task.error.trim(), 500)}`);
    }
    lines.push("");
  }
  lines.push(
    "Carry the conversation on with the human, in the thread:",
    "- Show the results briefly. The agents usually posted their images in the thread already: do not post them again (every image once in the thread); refer to them by name. Only post an image with mcp__orca__post_image (from Files, see the paths above) if no agent showed it yet. Otherwise a short summary; do not repeat what the agents already posted in full.",
    "- Put nothing on a board unless the human explicitly asked for it.",
    "- If it is still open where the results should go (e.g. as a reference, on a board, in a folder in Files) or which of several proposals the human prefers, ask once with mcp__orca__ask_human (options 2 to 4, recommended one), then do what the human picked yourself (write_file, board_create and board_edit, record_reference).",
    "- If something failed, say so in one sentence and offer to try again (retry_job) instead of retrying on your own.",
    "- Propose no plan unless the human asks for a code change.",
    "",
    "Original task:",
    tail(input.instruction, 1500),
  );
  if (input.recentMessages.length > 0) {
    lines.push("", "Latest messages in the thread:", ...input.recentMessages.map((entry) => `- ${tail(entry, 800)}`));
  }
  return lines.join("\n");
}

/** First line of a task's instruction, as its title. */
export function taskTitle(instruction: string): string {
  const first = instruction.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
  return first.replace(/^#+\s*/, "").slice(0, 80);
}
