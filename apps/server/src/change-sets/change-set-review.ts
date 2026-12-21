import type { ChecksState, JobStatus, PlanStatus, PullRequestState } from "@orca/protocol";
import { tail } from "../jobs/job-recovery.js";
import { type AutoMergeMember, autoMergeDecision, type BranchVerify } from "./change-set-rules.js";

// Approval via the coordinator: if a finished change set needs a decision (ready for approval without auto-merge,
// or auto-merge blocked), the request does not go as a silent button into the job panel but to the coordinator. A
// coordinator "approval" run (`reviewsJobId`) looks at the change set and merges itself via `merge_change_set`
// if the project settings cover it, otherwise it asks specifically in the main chat. This holds the pure rules and
// texts so that they can be tested without a database.

/** Why the coordinator is asked. */
export type ReviewTrigger =
  /** Without auto-merge: all PRs are open and mergeable, a human would have to approve. */
  | { readonly kind: "ready" }
  /** With auto-merge: hello-orca does not merge by itself according to the rules; `reason` is the reason as a sentence ending. */
  | { readonly kind: "blocked"; readonly reason: string };

/** A repository of the change set as the coordinator sees it. */
export interface ReviewRepository {
  readonly alias: string;
  readonly branch: string;
  readonly commitCount: number;
  readonly pullRequestUrl: string | null;
  readonly prState: PullRequestState | null;
  readonly mergeable: boolean | null;
  readonly checks: ChecksState | null;
}

/** A subtask of the plan the job belongs to. */
export interface ReviewPlanTask {
  readonly key: string;
  readonly number: number | null;
  readonly status: JobStatus | null;
}

/** The plan the job belongs to; the number is that of the coordinator run that proposed it. */
export interface ReviewPlan {
  readonly coordinatorNumber: number;
  readonly status: PlanStatus;
  readonly tasks: readonly ReviewPlanTask[];
}

/** Everything the approval run needs to know about the change set. */
export interface ReviewFacts {
  readonly number: number;
  readonly agentHandle: string;
  readonly instruction: string;
  /** Handle of the human who triggered the job; `null` if unknown. */
  readonly creatorHandle: string | null;
  readonly trigger: ReviewTrigger;
  /** Project setting "Auto-merge": only then may the coordinator merge on its own. */
  readonly autoMerge: boolean;
  readonly mergeMethod: string;
  readonly repositories: readonly ReviewRepository[];
  readonly plan: ReviewPlan | undefined;
  /** What humans wrote in the work's thread since the job started (oldest first), e.g. an approval in words. */
  readonly humanMessages?: readonly ReviewHumanMessage[];
}

/** A human's message in the work's thread, as the approval run sees it. */
export interface ReviewHumanMessage {
  readonly id: string;
  readonly author: string;
  readonly at: Date;
  readonly text: string;
}

/** First message in the main chat: the coordinator announces that it takes over the approval. */
export function reviewRootText(facts: Pick<ReviewFacts, "number" | "agentHandle" | "trigger" | "creatorHandle">): string {
  const subject = `Change set #${String(facts.number)} from ${facts.agentHandle}`;
  if (facts.trigger.kind === "ready") {
    const who = facts.creatorHandle === null ? "" : `@${facts.creatorHandle} `;
    return `${who}${subject} is ready for approval. I will look at it and get back here with a recommendation.`;
  }
  return `${subject} is not merged automatically: ${facts.trigger.reason}. I will look at it and either merge myself or ask here.`;
}

function prLine(repository: ReviewRepository): string {
  const pr = repository.pullRequestUrl ?? "no pull request";
  const mergeable = repository.mergeable === null ? "mergeability unknown" : repository.mergeable ? "mergeable" : "not mergeable";
  const checks = repository.checks === null ? "checks unknown" : `checks ${repository.checks}`;
  return `- ${repository.alias}: Branch ${repository.branch}, ${String(repository.commitCount)} Commit(s), ${pr}, PR ${repository.prState ?? "-"}, ${mergeable}, ${checks}`;
}

/** The task of the approval run: reason, PRs, plan and the job's original task. */
export function reviewInstruction(facts: ReviewFacts): string {
  const number = String(facts.number);
  const lines = [
    facts.trigger.kind === "ready"
      ? `Change set #${number} (@${facts.agentHandle}) is finished and ready for approval. "Auto-merge" is off in this project.`
      : `Change set #${number} (@${facts.agentHandle}) is not merged automatically: ${facts.trigger.reason}. "Auto-merge" is on in this project.`,
    facts.autoMerge
      ? `You may merge #${number} yourself with mcp__orca__merge_change_set if nothing speaks against it.`
      : `You may not merge #${number} on your own: a human must approve. If a human already approved it in words (see below), merge with approvalMessageId; otherwise give a recommendation and ask specifically.`,
    `Merge-Methode: ${facts.mergeMethod}.`,
    "",
    "Pull Requests:",
    ...facts.repositories.map(prLine),
  ];
  if (facts.plan !== undefined) {
    lines.push("", `The job belongs to the plan of #${String(facts.plan.coordinatorNumber)} (status: ${facts.plan.status}). Subtasks:`);
    for (const task of facts.plan.tasks) {
      lines.push(`- ${task.key}: ${task.number === null ? "no job yet" : `Job #${String(task.number)}`}, ${task.status ?? "waiting"}`);
    }
  }
  const said = facts.humanMessages ?? [];
  if (said.length > 0) {
    lines.push("", `What humans wrote in the thread since #${number} started (oldest first; id in brackets):`);
    for (const message of said) {
      lines.push(`- [${message.id}] ${message.author}, ${message.at.toISOString().slice(0, 16).replace("T", " ")}: ${tail(message.text.replace(/\s+/g, " ").trim(), 400)}`);
    }
  }
  lines.push("", `Original task of #${number}:`, tail(facts.instruction, 2000));
  return lines.join("\n");
}

/** Instructions for the approval run (the coordinator's team prompt). */
export function reviewTeamPrompt(): string {
  return [
    "You are the coordinator of this project. A finished change set (pull request) needs a decision: merge or ask a human. You change no files, commit nothing and propose no plan.",
    "",
    "Procedure:",
    "1. As the very first thing, call mcp__orca__post_message with one short sentence saying what you are checking.",
    "2. Look at the changes (git fetch, git diff origin/main...origin/<branch> in the repository) and the state in the task. With mcp__orca__read_messages you can read the chat.",
    "3. Check what humans already said (section \"What humans wrote\" in the task): if a human already approved this result in words (e.g. \"gut\", \"passt\", \"ok\", \"go\", \"merge\", \"looks good\") and nothing they said later contradicts it, that is the approval: do not ask again. Merge with mcp__orca__merge_change_set and pass approvalMessageId = the id of that message (hello-orca checks that this human may approve).",
    "4. Decide:",
    "   - If the task allows you to merge yourself, the work is complete, the PRs are mergeable and no checks are red: mcp__orca__merge_change_set with job and one sentence in reason. If a plan has failed, only merge if this step is complete on its own and breaks nothing.",
    "   - If the job is waiting for something that will come by itself soon (running checks, a new attempt at a plan step on the same branch), do not merge and say what it is waiting for.",
    "   - Otherwise (no merge permission, conflict, red checks, doubt about the content): merge nothing, ask the human.",
    "",
    "Your last message appears in the main chat directly for the human, with the button \"Approve and merge\" below it. Write at most three short sentences: what the change set contains, whether you merged, and if not, a clear question with the options (e.g. \"Merge? Click Approve and merge or reply with yes.\").",
    "If the merge_change_set tool is missing, ask the human.",
  ].join("\n");
}

/** Message in the main chat when the approval run itself fails. */
export function reviewFailedText(reviewNumber: number, jobNumber: number): string {
  return `The approval check #${String(reviewNumber)} for change set #${String(jobNumber)} failed. Please look at #${String(jobNumber)} and approve it with "Approve and merge".`;
}

/** An approval run that is currently assessing or has assessed the change set. */
export interface ReviewRun {
  readonly number: number;
  readonly status: JobStatus;
}

/** What the display needs in the change set. */
export interface AutoMergeNoteFacts {
  readonly autoMerge: boolean;
  readonly status: string;
  readonly members: readonly AutoMergeMember[];
  readonly plan: Pick<ReviewPlan, "coordinatorNumber" | "status"> | undefined;
  readonly notice: string | null;
  readonly review: ReviewRun | undefined;
  /** Latest result of the verify loop on the branch. */
  readonly verify?: BranchVerify | null;
}

/**
 * A sentence in the change set about what it is waiting for or who decides: "hello-orca merges automatically as soon as the plan of #35 is
 * done", "The coordinator is checking the approval (#52)". `null` if there is nothing to say (not open, no auto-merge
 * and no check).
 */
export function autoMergeNote(facts: AutoMergeNoteFacts): string | null {
  if (facts.status !== "open" && facts.status !== "conflict") {
    return null;
  }
  if (facts.review !== undefined) {
    const active = facts.review.status === "queued" || facts.review.status === "assigned" || facts.review.status === "running" || facts.review.status === "waiting_for_input";
    if (active) {
      return `The coordinator is checking the approval (#${String(facts.review.number)}).`;
    }
    if (facts.review.status === "succeeded") {
      return `The coordinator has looked at the approval (#${String(facts.review.number)}); its recommendation is in the main chat.`;
    }
  }
  if (!facts.autoMerge || facts.status !== "open") {
    return null;
  }
  if (facts.notice !== null) {
    return `Not merged automatically: ${facts.notice}.`;
  }
  const decision = autoMergeDecision(facts.members, facts.plan?.status ?? null, facts.verify ?? null);
  switch (decision.kind) {
    case "merge":
      return "hello-orca merges automatically.";
    case "wait":
      return decision.until === "plan" && facts.plan !== undefined
        ? `hello-orca merges automatically as soon as the plan of #${String(facts.plan.coordinatorNumber)} is done.`
        : `hello-orca merges automatically as soon as it can continue: ${decision.reason}.`;
    case "blocked":
      return `Not merged automatically: ${decision.reason}.`;
  }
}
