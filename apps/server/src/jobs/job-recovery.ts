import { type JobStatus, RECOVERY_MAX_ATTEMPTS } from "@orca/protocol";
import { type TeamOverview } from "../plans/coordinator.js";

// Error handling by the coordinator: if a job fails that other jobs or a plan are waiting for, the
// server starts a coordinator run ("failure analysis"). It looks at the cause and restarts the job via `retry_job`,
// with an adjusted task or to another team. At most `RECOVERY_MAX_ATTEMPTS` times per task; after that hello-orca asks
// a human. This holds the pure rules and texts so that they can be tested without a database.

/** Maximum length of the error message and last output in the failure analysis task. */
const EXCERPT_MAX_LENGTH = 3000;

/** What the decision about a failure analysis needs. */
export interface RecoveryCandidate {
  readonly status: string;
  readonly coordinator: boolean;
  readonly error: string | null;
  /** How often the task has already been retried (length of the chain via `retryOfJobId`). */
  readonly attempts: number;
  /** Does the job belong to a running plan, or are jobs waiting for it? */
  readonly awaited: boolean;
  /** Is a failure analysis already running for this job? */
  readonly recovering: boolean;
}

/**
 * `restart`: restart the job as it is; `start`: start a failure analysis; `give_up`: limit reached, ask a human;
 * `skip`: do nothing.
 */
export type RecoveryDecision = "restart" | "start" | "give_up" | "skip";

/** Start of the error of a job whose agent called `report_blocked`. */
export const BLOCKED_ERROR_PREFIX = "Blocked: ";

/** Errors that say nothing about the task: dropped connection, overloaded API, vanished host or container. */
const TEMPORARY_ERROR =
  /the host reported no result|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EPIPE)\b|socket hang up|connection (?:error|reset|closed|dropped|lost)|network (?:error|timeout)|fetch failed|overloaded|(?:API Error|status(?: code)?|HTTP)[: ]+(?:500|502|503|504|529)\b|no such container|container \S+ is (?:not running|restarting)/i;

/**
 * Whether an error is clearly temporary. Red checks never are: their output can contain anything, also "ECONNREFUSED"
 * from the project's own tests.
 */
export function isTemporaryError(error: string | null): boolean {
  return error !== null && !error.startsWith("The checks \"") && !error.startsWith(BLOCKED_ERROR_PREFIX) && TEMPORARY_ERROR.test(error);
}

/**
 * Whether the coordinator takes care of a finished job. Only failed (not cancelled) ordinary jobs that
 * something is waiting for. A retry does not fix a usage limit; the message about it is already in the chat. The first
 * failure with a clearly temporary error only needs a restart, no analysis; if it fails again, the coordinator looks.
 */
export function recoveryDecision(candidate: RecoveryCandidate): RecoveryDecision {
  if (candidate.status !== "failed" || candidate.coordinator || !candidate.awaited || candidate.recovering) {
    return "skip";
  }
  if (/usage limit|nutzungslimit/i.test(candidate.error ?? "")) {
    return "skip";
  }
  if (candidate.attempts >= RECOVERY_MAX_ATTEMPTS) {
    return "give_up";
  }
  return candidate.attempts === 0 && isTemporaryError(candidate.error) ? "restart" : "start";
}

/** Shortens a long text to its end (for outputs the important part is usually last). */
export function tail(text: string, max: number = EXCERPT_MAX_LENGTH): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `…${trimmed.slice(trimmed.length - max + 1)}` : trimmed;
}

/** The failed job as the failure analysis sees it. */
export interface FailedJobFacts {
  readonly number: number;
  readonly agentHandle: string;
  readonly instruction: string;
  readonly error: string | null;
  readonly lastOutput: string | undefined;
  /** Key of the plan subtask, if the job belongs to a plan. */
  readonly planTaskKey: string | undefined;
  /** Numbers of the jobs waiting for it. */
  readonly waitingJobNumbers: readonly number[];
  /** Which repair attempt this is (from 1). */
  readonly attempt: number;
}

/** First message in the main chat: the coordinator announces that it takes care of it. */
export function recoveryRootText(facts: Pick<FailedJobFacts, "number" | "agentHandle" | "planTaskKey">): string {
  const step = facts.planTaskKey === undefined ? "" : `, plan step ${facts.planTaskKey}`;
  return `Job #${String(facts.number)} (@${facts.agentHandle}${step}) failed. I will look at the cause and take care of it so that things keep moving.`;
}

/** Message in the main chat when the automatic attempts are used up. */
export function giveUpText(facts: Pick<FailedJobFacts, "number" | "agentHandle" | "waitingJobNumbers">): string {
  const waiting =
    facts.waitingJobNumbers.length === 0 ? "" : ` Waiting for it: ${facts.waitingJobNumbers.map((number) => `#${String(number)}`).join(", ")}.`;
  return `Job #${String(facts.number)} (@${facts.agentHandle}) failed even after ${String(RECOVERY_MAX_ATTEMPTS)} automatic repair attempts. Please look at it and restart it with "Try again" or an adjusted task.${waiting}`;
}

/** Message in the main chat when the failure analysis itself fails (e.g. no runner, time limit). */
export function recoveryFailedText(recoveryNumber: number, failedNumber: number): string {
  return `The failure analysis #${String(recoveryNumber)} for job #${String(failedNumber)} itself failed. Please look at #${String(failedNumber)} and restart it with "Try again" or an adjusted task.`;
}

/** The failure analysis task: error, last output, original task and who is waiting. */
export function recoveryInstruction(facts: FailedJobFacts): string {
  const lines = [
    `Job #${String(facts.number)} (@${facts.agentHandle}${facts.planTaskKey === undefined ? "" : `, plan step ${facts.planTaskKey}`}) failed. Make sure things keep moving.`,
    `This is repair attempt ${String(facts.attempt)} of at most ${String(RECOVERY_MAX_ATTEMPTS)}.`,
  ];
  if (facts.waitingJobNumbers.length > 0) {
    lines.push(`Waiting for this job: ${facts.waitingJobNumbers.map((number) => `#${String(number)}`).join(", ")}.`);
  }
  lines.push("", "Error message:", tail(facts.error ?? "(no error message)"));
  if (facts.lastOutput !== undefined && facts.lastOutput.trim() !== "") {
    lines.push("", "Last output of the agent:", tail(facts.lastOutput));
  }
  lines.push("", "Original task of the job:", tail(facts.instruction));
  return lines.join("\n");
}

/** Instructions for the failure analysis (team prompt of the coordinator run): procedure, tool, teams. */
export function recoveryTeamPrompt(teams: readonly TeamOverview[], failedJobNumber: number): string {
  const lines = [
    "You are the coordinator of this project and take care of a failed job so that the plan or the waiting jobs keep running. You change no files and commit nothing. Do not propose a plan.",
    "If the error starts with \"Blocked:\", the agent could not do the task. Retry only once what it names is there; otherwise say what is missing and ask a human with ask_human.",
    "",
    "Procedure:",
    "1. As the very first thing, call mcp__orca__post_message with one short sentence saying what you are doing.",
    "2. Find the cause: the error message and last output are in the task. You may read the repositories and read the chat with mcp__orca__read_messages.",
    `3. Act yourself with mcp__orca__retry_job (job: ${String(failedJobNumber)}), at most one call:`,
    "   - Temporary error (time limit, network, dropped connection, runner restarted): restart without instruction.",
    "   - If the task was the cause (unclear, too big, wrong approach, test fails, merge conflict with predecessors): restart with instruction, a complete, adjusted task that names the cause and sets out the way.",
    "   - If another team fits better: additionally specify target.",
    "   - If another job has meanwhile done the work: no new attempt, but mcp__orca__release_job for each waiting job (from: the failed job, replaceWith: the other job). After that you close the failed job with mcp__orca__close_job (job, reason: what made it done).",
    "4. If the error cannot be fixed without a human (missing credentials or rights, usage limit, a decision is needed), restart nothing.",
    "",
    "Your last message appears in the chat: one or two sentences on what the cause was and what you did; in case 4, what a human has to do.",
    "",
    "Teams and agents for target:",
  ];
  for (const overview of teams) {
    const agents = overview.agents.map((agent) => `@${agent.handle}`).join(", ");
    lines.push(`- Team ${overview.team.name} (@${overview.team.handle})${agents === "" ? "" : `: ${agents}`}${overview.team.task === "" ? "" : ` – ${overview.team.task}`}`);
  }
  return lines.join("\n");
}

/** A job in whose thread a human writes while the job is not running. */
export interface ThreadJobFacts {
  readonly number: number;
  readonly attempt: number;
  readonly agentHandle: string;
  readonly status: string;
  readonly queueReason: string | null;
  readonly error: string | null;
  readonly instruction: string;
  /** Direct predecessors with status. */
  readonly predecessors: readonly { readonly number: number; readonly status: string }[];
  /** The thread's latest messages, oldest first ("author: text"). */
  readonly recentMessages: readonly string[];
}

/** The coordinator's first message in a job's thread when a human writes there. */
export function threadReplyRootText(number: number): string {
  return `The coordinator is looking at job #${String(number)} and your message.`;
}

const APPROVING_WORDS = new Set(["ja", "yes", "yep", "ok", "okay", "gut", "passt", "super", "perfekt", "go", "merge", "mergen", "freigeben", "freigegeben", "approve", "approved", "lgtm", "good", "👍"]);
const FILLER_WORDS = new Set(["bitte", "please", "it", "looks", "sieht", "aus"]);
const APPROVAL_MAX_WORDS = 4;

/** Whether a message is nothing but an approval ("yes", "ok, merge"); anything it says beyond that needs a closer look. */
export function isApprovalText(message: string): boolean {
  const words = message.toLowerCase().split(/[\s.,!]+/).filter((word) => word !== "");
  return words.length <= APPROVAL_MAX_WORDS && words.some((word) => APPROVING_WORDS.has(word)) && words.every((word) => APPROVING_WORDS.has(word) || FILLER_WORDS.has(word));
}

/** Addition to `threadReplyInstruction` when the message approves the job's open change set in words. */
export function approvalInstruction(number: number): string {
  return `Change set #${String(number)} is open and waits for approval; the message approves it. Merge it with mcp__orca__merge_change_set (job: ${String(number)}) and say briefly what is being merged. If the tool refuses, say why and what is to be done.`;
}

/** The task of a job that has not started yet, with a message a human wrote in its thread meanwhile. */
export function instructionWithReply(instruction: string, message: string): string {
  return `${instruction}\n\nA human added in the thread before the start (this counts where it differs from the task above):\n${message}`;
}

/** Addition to `threadReplyInstruction` when the message was added to the waiting job's task. */
export function addedToTaskNote(number: number): string {
  return `hello-orca has already added this message to the task of #${String(number)}; the agent reads it when it starts. Do not restart the job to pass it on. If the message is only such a hint, confirm in one sentence that it is in the task and change nothing.`;
}

/** The coordinator's task: the human's message and the job's state. */
export function threadReplyInstruction(message: string, facts: ThreadJobFacts): string {
  const lines = [
    `A human writes in the thread of job #${String(facts.number)} (@${facts.agentHandle}${facts.attempt > 1 ? `, attempt ${String(facts.attempt)}` : ""}):`,
    message,
    "",
    `State of #${String(facts.number)}: ${facts.status}${facts.queueReason === null ? "" : ` (${facts.queueReason})`}.`,
  ];
  if (facts.error !== null && facts.error !== "") {
    lines.push(`Error: ${tail(facts.error, 1500)}`);
  }
  if (facts.predecessors.length > 0) {
    lines.push(`Predecessors: ${facts.predecessors.map((row) => `#${String(row.number)} (${row.status})`).join(", ")}.`);
  }
  lines.push("", "Task of the job:", tail(facts.instruction, 1500));
  if (facts.recentMessages.length > 0) {
    lines.push("", "Latest messages in the thread:", ...facts.recentMessages.map((entry) => `- ${tail(entry, 500)}`));
  }
  return lines.join("\n");
}

/** Instructions for the coordinator that answers in a job's thread and resolves stalls itself. */
export function threadReplyTeamPrompt(teams: readonly TeamOverview[]): string {
  const lines = [
    "You are the coordinator of this project. A human wrote in the thread of a job that is currently not running. You answer there. You change no files and propose no plan.",
    "",
    "Procedure:",
    "1. Answer questions about the state briefly and concretely (state, reason, what happens next).",
    "2. If the job is stuck, resolve it yourself instead of just reporting:",
    "   - If it waits for a failed predecessor whose work another job has done (e.g. \"#19 was fixed by #31\"): mcp__orca__release_job with job, from (the failed predecessor) and replaceWith (the job that fixed it).",
    "   - If the predecessor is no longer needed: mcp__orca__release_job with job and from, without replaceWith.",
    "   - If a job failed and should run again: mcp__orca__retry_job (job, optionally an adjusted task in instruction). The new attempt keeps the number.",
    "   - If a job's work is done, replaced by another job or no longer needed (failed, conflict, waiting for an obsolete predecessor): do not restart it, but use mcp__orca__close_job with job and reason (one sentence on what made it done). If a whole plan is obsolete: mcp__orca__close_plan (plan: number of the plan's coordinator job).",
    "3. If it is unclear what the human wants, or a decision is needed, ask briefly in your answer and change nothing.",
    "",
    "Your last message appears in the thread: one to three sentences on what the state is and what you did.",
    "",
    "Teams and agents:",
  ];
  for (const overview of teams) {
    const agents = overview.agents.map((agent) => `@${agent.handle}`).join(", ");
    lines.push(`- Team ${overview.team.name} (@${overview.team.handle})${agents === "" ? "" : `: ${agents}`}`);
  }
  return lines.join("\n");
}

/** Statuses after which a reply in the thread continues the work instead of asking the coordinator about the state. */
export const CONTINUABLE_STATUSES: readonly JobStatus[] = ["succeeded", "cancelled"];

/** Facts about the finished job that a reply in its thread continues. */
export interface ContinuationFacts {
  readonly number: number;
  readonly agentHandle: string;
  readonly coordinator: boolean;
  readonly branch: string;
  readonly instruction: string;
  /** The thread's latest messages, oldest first ("author: text"). */
  readonly recentMessages: readonly string[];
}

/** The system message in the thread that becomes the root of the continuation. */
export function continuationRootText(previous: number, next: number, agentHandle: string): string {
  return `Continuing #${String(previous)} as #${String(next)} (@${agentHandle}).`;
}

/**
 * Task of the continuation: the human's reply first, then what was done so far. The thread's latest messages are always
 * included, so the work can continue even when the CLI's session cannot be resumed (other CLI, plugin off).
 */
export function continuationInstruction(message: string, facts: ContinuationFacts): string {
  const lines = [
    message,
    "",
    `(This continues job #${String(facts.number)} in the same thread. A human replied to its result; carry on from where it ended.`,
    facts.coordinator
      ? "Your earlier answer is in the thread below. If the human agrees to a proposal you made, do it now (e.g. propose the plan)."
      : `Your branch "${facts.branch}" contains the state so far; your result ends up in the same pull request.`,
    "",
    "Original task:",
    tail(facts.instruction, 1500),
  ];
  if (facts.recentMessages.length > 0) {
    lines.push("", "Latest messages in the thread:", ...facts.recentMessages.map((entry) => `- ${tail(entry, 1500)}`));
  }
  lines.push(")");
  return lines.join("\n");
}
