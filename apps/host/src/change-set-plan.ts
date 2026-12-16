import type { ChecksState, MergeMethod, PullRequestState } from "@orca/protocol";
import { z } from "zod";

// Pure functions for change sets: argument lists for `gh` (without a shell), evaluation of the JSON responses of `gh` and
// the classification of a PR (mergeable, conflict, blocked). Nothing here executes anything; `ChangeSetExecutor` does that.

/**
 * An entry of `statusCheckRollup`: a `CheckRun` (`status`, `conclusion`) or a `StatusContext` (`state`).
 * Tolerant: all fields are optional or `null`, unknown fields and values are not enforced.
 */
export const GhCheckEntry = z.object({
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  state: z.string().nullish(),
});
export type GhCheckEntry = z.infer<typeof GhCheckEntry>;

/** Response of `gh pr view <n> --json state,mergeable,mergeStateStatus,statusCheckRollup`. Unknown values are not enforced. */
export const GhPrView = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  mergeStateStatus: z.string(),
  /** Missing or `null` if the repository has no checks (or `gh` does not provide them). */
  statusCheckRollup: z.array(GhCheckEntry).nullish(),
});
export type GhPrView = z.infer<typeof GhPrView>;

/** Response of `gh pr view <n> --json state,mergeCommit` after the merge; the merge commit is missing if GitHub does not provide it. */
export const GhMergedPrView = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  mergeCommit: z.object({ oid: z.string().regex(/^[0-9a-f]{40}$/) }).nullable(),
});
export type GhMergedPrView = z.infer<typeof GhMergedPrView>;

/** Response of `gh pr view <branch> --json url` (conflict job: the branch's PR). */
export const GhPrUrl = z.object({ url: z.string().regex(/^https:\/\/github\.com\/[^\s]+\/pull\/\d+$/).max(500) });
export type GhPrUrl = z.infer<typeof GhPrUrl>;

/** A line of the classification of a PR before the merge. */
export interface PrCheck {
  readonly prState: PullRequestState;
  readonly mergeable: boolean | null;
  /** Reason why the PR must not be merged now; `undefined` if it is mergeable. */
  readonly blocker: string | undefined;
  /** `true` if the merge leads to a conflict (then nothing is merged). */
  readonly conflict: boolean;
  /** Summary of the checks (`none` if there are none). */
  readonly checks: ChecksState;
}

// All `gh` commands run in the git sidecar without checkout; `repo` is `[HOST/]OWNER/REPO` (`ghRepoOf` in `job-plan.ts`).

/**
 * `[HOST/]OWNER/REPO` for `gh --repo` from the address of a pull request (`https://github.com/o/r/pull/7`); for github.com
 * without host. `undefined` if the address does not have this form.
 */
export function ghRepoOfPullRequest(pullRequestUrl: string): string | undefined {
  const match = /^https:\/\/(?<host>[A-Za-z0-9.-]+)\/(?<owner>[A-Za-z0-9._][A-Za-z0-9._-]*)\/(?<repo>[A-Za-z0-9._][A-Za-z0-9._-]*)\/pull\/\d+$/.exec(pullRequestUrl);
  const { host, owner, repo } = match?.groups ?? {};
  if (host === undefined || owner === undefined || repo === undefined) {
    return undefined;
  }
  return host === "github.com" ? `${owner}/${repo}` : `${host}/${owner}/${repo}`;
}

/** Arguments for `gh pr view <n>`; state and mergeability (FR-CHAT-06). */
export function prViewArgv(repo: string, prNumber: number): string[] {
  return ["gh", "pr", "view", String(prNumber), "--repo", repo, "--json", "state,mergeable,mergeStateStatus,statusCheckRollup"];
}

/** Arguments for `gh pr view <n>` after the merge: state and merge commit. */
export function prMergedViewArgv(repo: string, prNumber: number): string[] {
  return ["gh", "pr", "view", String(prNumber), "--repo", repo, "--json", "state,mergeCommit"];
}

/** Arguments for `gh pr merge <n> --<method>`; the branch is kept (FR-JOB-05). */
export function prMergeArgv(repo: string, prNumber: number, method: MergeMethod): string[] {
  return ["gh", "pr", "merge", String(prNumber), "--repo", repo, `--${method}`, "--delete-branch=false"];
}

/** Arguments for `gh pr view <branch>`: the URL of the PR for an existing branch (conflict job). */
export function prUrlOfBranchArgv(repo: string, branch: string): string[] {
  return ["gh", "pr", "view", branch, "--repo", repo, "--json", "url"];
}

/** `conclusion` of a `CheckRun` that counts as failed; `neutral`, `skipped` and `success` count as fine. */
const FAILING_CONCLUSIONS: readonly string[] = ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];
/** `state` of a `StatusContext` that counts as failed. */
const FAILING_STATES: readonly string[] = ["FAILURE", "ERROR"];
/** `state` of a `StatusContext` that is still running. */
const PENDING_STATES: readonly string[] = ["PENDING", "EXPECTED"];

/** The state of a single entry: `failing`, `pending` or `passing`. */
function checkEntryState(entry: GhCheckEntry): Exclude<ChecksState, "none"> {
  const conclusion = entry.conclusion?.toUpperCase() ?? "";
  const state = entry.state?.toUpperCase() ?? "";
  if (FAILING_CONCLUSIONS.includes(conclusion) || FAILING_STATES.includes(state)) {
    return "failing";
  }
  if (PENDING_STATES.includes(state)) {
    return "pending";
  }
  // A CheckRun without a conclusion is still running (QUEUED, IN_PROGRESS, WAITING, PENDING, REQUESTED).
  if (state === "" && conclusion === "" && entry.status?.toUpperCase() !== "COMPLETED") {
    return "pending";
  }
  return "passing";
}

/**
 * Summarizes the entries of `statusCheckRollup`: `none` without entries, `failing` as soon as one has failed
 * (even if others are still running), otherwise `pending` while one is running, otherwise `passing`. `neutral` and `skipped` count
 * as fine.
 */
export function summarizeChecks(rollup: readonly GhCheckEntry[] | null | undefined): ChecksState {
  if (rollup === null || rollup === undefined || rollup.length === 0) {
    return "none";
  }
  const states = rollup.map(checkEntryState);
  if (states.includes("failing")) {
    return "failing";
  }
  return states.includes("pending") ? "pending" : "passing";
}

/** States of `mergeStateStatus` in which GitHub refuses the merge or has not yet decided. */
const BLOCKING_STATUSES: readonly string[] = ["BLOCKED", "DRAFT", "UNKNOWN"];

/**
 * Classifies a PR after `gh pr view`. `conflict` is set when git reports the conflict (`CONFLICTING` or
 * `DIRTY`); `blocker` names other reasons why the merge does not succeed now (required checks, draft, unknown).
 */
export function classifyPr(view: GhPrView): PrCheck {
  const checks = summarizeChecks(view.statusCheckRollup);
  if (view.state === "MERGED") {
    return { prState: "merged", mergeable: null, blocker: "is already merged", conflict: false, checks };
  }
  if (view.state === "CLOSED") {
    return { prState: "closed", mergeable: null, blocker: "is closed", conflict: false, checks };
  }
  const mergeable = view.mergeable === "MERGEABLE" ? true : view.mergeable === "CONFLICTING" ? false : null;
  if (view.mergeable === "CONFLICTING" || view.mergeStateStatus === "DIRTY") {
    return { prState: "conflict", mergeable: false, blocker: "has a merge conflict", conflict: true, checks };
  }
  if (mergeable !== true) {
    return { prState: "open", mergeable, blocker: "is not mergeable yet (GitHub is still checking)", conflict: false, checks };
  }
  if (BLOCKING_STATUSES.includes(view.mergeStateStatus)) {
    return { prState: "open", mergeable, blocker: `is blocked by GitHub (${view.mergeStateStatus})`, conflict: false, checks };
  }
  return { prState: "open", mergeable, blocker: undefined, conflict: false, checks };
}

/** Whether `gh` returned a response matching the schema; otherwise the reason for the log. */
export function parseGhJson<T extends z.ZodType>(schema: T, stdout: string): z.output<T> | undefined {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}
