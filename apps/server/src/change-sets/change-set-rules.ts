import type { ChangeSetStatus, MergeOutcomeStatus, PlanStatus, PullRequestState } from "@orca/protocol";
import type { JobRepositoryRow } from "../db/schema.js";

/** The number of the pull request from its URL (`https://github.com/o/r/pull/7` → 7); `null` if it is not a PR URL. */
export function pullRequestNumber(url: string | null): number | null {
  if (url === null) {
    return null;
  }
  const match = /\/pull\/(\d+)\/?$/.exec(url);
  const digits = match?.[1] ?? "";
  return /^[1-9]\d*$/.test(digits) ? Number(digits) : null;
}

/**
 * The repositories that make up a change set: all that the runner pushed (FR-MERGE-01). Repositories without
 * changes have no PR and do not belong to it.
 */
export function changeSetMembers(repositories: readonly JobRepositoryRow[]): JobRepositoryRow[] {
  return repositories.filter((repository) => repository.pushed);
}

/** hello-orca can only merge if every pushed repository has a pull request (otherwise "merge manually"). */
export function mergeableByOrca(members: readonly JobRepositoryRow[]): boolean {
  return members.length > 0 && members.every((member) => member.prNumber !== null);
}

/**
 * Ready for approval: every PR is open and GitHub reports it as mergeable (FR-NOTI-01). Only then is the
 * notification written to the job creator.
 */
export function isReadyForApproval(members: readonly JobRepositoryRow[]): boolean {
  return mergeableByOrca(members) && members.every((member) => member.prState === "open" && member.mergeable === true);
}

/**
 * Order of the repositories by the project's merge order (FR-MERGE-04). Repositories not named
 * follow alphabetically.
 */
export function inMergeOrder(members: readonly JobRepositoryRow[], mergeOrder: readonly string[]): JobRepositoryRow[] {
  const rank = (alias: string): number => {
    const index = mergeOrder.indexOf(alias);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...members].sort((a, b) => rank(a.alias) - rank(b.alias) || a.alias.localeCompare(b.alias));
}

/**
 * Status after an update of the PRs (`prStatus`). During a merge run (`approved`, `merging`) the
 * status does not change; a change set that is already partly merged stays so until the rest is resolved.
 */
export function statusAfterRefresh(current: ChangeSetStatus, members: readonly JobRepositoryRow[], orcaMergeable: boolean): ChangeSetStatus {
  if (current === "approved" || current === "merging") {
    return current;
  }
  if (members.some((member) => member.prState === "closed")) {
    return "closed";
  }
  if (members.some((member) => member.prState === "conflict")) {
    return "conflict";
  }
  if (orcaMergeable && members.length > 0 && members.every((member) => member.prState === "merged")) {
    return "merged";
  }
  if (current === "partially_merged") {
    return current;
  }
  return "open";
}

/** Status after a merge run (`mergeResult`). */
export function statusAfterMerge(outcome: MergeOutcomeStatus): ChangeSetStatus {
  return outcome;
}

/** Short name of a PR state for chat messages. */
export function prStateLabel(state: PullRequestState | null): string {
  switch (state) {
    case "open":
      return "open";
    case "merged":
      return "merged";
    case "closed":
      return "closed";
    case "conflict":
      return "conflict";
    case "unknown":
      return "unknown";
    case null:
      return "no pull request";
  }
}

/** Name of a change set state for chat and error messages. */
export function changeSetStatusLabel(status: ChangeSetStatus): string {
  switch (status) {
    case "open":
      return "open";
    case "approved":
      return "approved";
    case "merging":
      return "being merged";
    case "merged":
      return "merged";
    case "partially_merged":
      return "partly merged";
    case "conflict":
      return "conflict";
    case "failed":
      return "failed";
    case "closed":
      return "closed";
  }
}

/** What `autoMergeDecision` needs to know about a repository of the change set. */
export type AutoMergeMember = Pick<JobRepositoryRow, "alias" | "prNumber" | "prState" | "mergeable" | "checks">;

/** What a waiting change set is waiting for: the plan (no need to ask, the plan triggers it) or GitHub (re-query regularly). */
export type AutoMergeWait = "plan" | "github";

/**
 * Decision of the auto-merge: `merge` (merge now), `wait` (check again later, `reason` for the log) or
 * `blocked` (hello-orca does not merge; `reason` is the reason as a sentence ending for the chat, e.g. "hello" has a merge conflict).
 */
export type AutoMergeDecision =
  | { readonly kind: "merge" }
  | { readonly kind: "wait"; readonly reason: string; readonly until: AutoMergeWait }
  | { readonly kind: "blocked"; readonly reason: string };

/**
 * Should hello-orca merge an open change set itself? Pure function over the PR state of the repositories and the plan's
 * state (`null`: the job belongs to no plan).
 *
 * - Plan: only at `done`; `failed` and `rejected` block, a running plan waits (before the PR state counts,
 *   since later subtasks can still change an intermediate state).
 * - Blocked: no PR, PR closed or already merged, conflict, red checks. This takes precedence over waiting so that
 *   a conflict in one repository does not disappear behind running checks of another.
 * - Waiting: mergeability still unknown or checks running.
 * - hello-orca's own verify loop (`verify`, latest result on the branch): red blocks like red GitHub checks, so that a
 *   repository without CI is not merged with failing tests.
 * - Unknown checks (`null`, host without check query) count like `none`: hello-orca does not wait for them; the check
 *   at the merge itself (`gh pr merge`, GitHub's required checks) remains as protection.
 */
export function autoMergeDecision(members: readonly AutoMergeMember[], planStatus: PlanStatus | null, verify: BranchVerify | null = null): AutoMergeDecision {
  if (planStatus === "failed" || planStatus === "rejected") {
    return { kind: "blocked", reason: "the plan is not completely finished" };
  }
  if (planStatus !== null && planStatus !== "done") {
    return { kind: "wait", reason: "the plan is still running", until: "plan" };
  }
  const withoutPr = members.find((member) => member.prNumber === null);
  if (members.length === 0 || withoutPr !== undefined) {
    return { kind: "blocked", reason: withoutPr === undefined ? "it contains no changes" : `"${withoutPr.alias}" has no pull request` };
  }
  const closed = members.find((member) => member.prState === "closed");
  if (closed !== undefined) {
    return { kind: "blocked", reason: `the pull request of "${closed.alias}" is closed` };
  }
  const merged = members.find((member) => member.prState === "merged");
  if (merged !== undefined) {
    return { kind: "blocked", reason: `the pull request of "${merged.alias}" is already merged` };
  }
  const conflict = members.find((member) => member.prState === "conflict" || member.mergeable === false);
  if (conflict !== undefined) {
    return { kind: "blocked", reason: conflictReason(conflict.alias) };
  }
  if (verify?.ok === false) {
    return { kind: "blocked", reason: verifyRedReason(verify.command) };
  }
  const failing = members.find((member) => member.checks === "failing");
  if (failing !== undefined) {
    return { kind: "blocked", reason: `checks in "${failing.alias}" are red` };
  }
  const unknown = members.find((member) => member.prState !== "open" || member.mergeable !== true);
  if (unknown !== undefined) {
    return { kind: "wait", reason: `the merge status of "${unknown.alias}" is still unknown`, until: "github" };
  }
  const pending = members.find((member) => member.checks === "pending");
  if (pending !== undefined) {
    return { kind: "wait", reason: `checks in "${pending.alias}" are still running`, until: "github" };
  }
  return { kind: "merge" };
}

/** What the approval of a ready change set without auto-merge needs. */
export interface ApprovalFacts {
  readonly members: readonly AutoMergeMember[];
  readonly planStatus: PlanStatus | null;
  readonly verify: BranchVerify | null;
  /** Humans wrote in the work's thread since the job started (e.g. an approval in words or a condition). */
  readonly humansWrote: boolean;
  /** It has been waiting for GitHub's checks for too long (`autoMergeGivenUp`). */
  readonly givenUp: boolean;
}

/**
 * Who is asked about a change set that is ready for approval (`isReadyForApproval`) in a project without auto-merge:
 *
 * - `wait`: the plan or GitHub's checks are still running; asked again on the next query.
 * - `human`: nothing needs judgement (checks green, nothing written in the thread). hello-orca asks for the approval
 *   itself, without a coordinator run.
 * - `coordinator`: something has to be looked at (red checks, no checks at all, a failed plan, human messages).
 */
export function approvalStep(facts: ApprovalFacts): "wait" | "human" | "coordinator" {
  const decision = autoMergeDecision(facts.members, facts.planStatus, facts.verify);
  if (decision.kind === "blocked") {
    return "coordinator";
  }
  if (decision.kind === "wait") {
    return decision.until === "github" && facts.givenUp ? "coordinator" : "wait";
  }
  const checked = facts.verify?.ok === true || facts.members.every((member) => member.checks === "passing");
  return checked && !facts.humansWrote ? "human" : "coordinator";
}

/** Latest result of hello-orca's verify loop on a change set's branch. */
export interface BranchVerify {
  readonly ok: boolean;
  readonly command: string | null;
}

/** Reason in the chat when the verify loop stayed red. */
export function verifyRedReason(command: string | null): string {
  return command === null ? "hello-orca's checks stayed red" : `hello-orca's checks "${command}" stayed red`;
}

/** Reason in the chat when a repository has a merge conflict (worded the same so that hello-orca reports it only once). */
export function conflictReason(alias: string): string {
  return `"${alias}" has a merge conflict`;
}

/** After this time since creation, auto-merge gives up waiting for checks and reports it once. */
export const AUTO_MERGE_GIVE_UP_MS = 2 * 60 * 60 * 1000;

/** The reason shown in the chat after giving up (and stored as `autoMergeNotice`). */
export const AUTO_MERGE_GIVE_UP_REASON = "it has been waiting for checks for 2 hours, please check it yourself";

/** Whether a change set that is waiting for checks is given up on: `AUTO_MERGE_GIVE_UP_MS` since creation have passed. */
export function autoMergeGivenUp(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= AUTO_MERGE_GIVE_UP_MS;
}
