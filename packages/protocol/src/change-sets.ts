import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Change sets and merge (FR-MERGE-01..05): state, merge order, merge method and project settings.
// The wire protocol to the host (mergeChangeSet, refreshChangeSet, prStatus, mergeResult) is in `host.ts`.

/** Alias of a repository (like `RepositorySpec.alias`). */
const RepositoryAlias = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

/**
 * State of a change set (FR-MERGE-03/04):
 * `open` (waiting for approval), `approved` (approved), `merging` (merge running in the runner), `merged` (all merged),
 * `partially_merged` (some merged, rest not), `conflict` (merge conflict, conflict job possible), `failed` (merge
 * failed without change), `closed` (a PR was closed without merge).
 */
export const ChangeSetStatus = z.enum(["open", "approved", "merging", "merged", "partially_merged", "conflict", "failed", "closed"]);
export type ChangeSetStatus = z.infer<typeof ChangeSetStatus>;

/** State of a pull request per repository; `null` in the change set means: no PR (comparison link only). */
export const PullRequestState = z.enum(["open", "merged", "closed", "conflict", "unknown"]);
export type PullRequestState = z.infer<typeof PullRequestState>;

/** A decision about a finished change set that waits for a human (see `Job.pendingDecision`). */
export const PendingDecision = z.enum(["approval", "conflict"]);
export type PendingDecision = z.infer<typeof PendingDecision>;

/** Merge method of the project setting (`gh pr merge --<method>`). */
export const MergeMethod = z.enum(["merge", "squash", "rebase"]);
export type MergeMethod = z.infer<typeof MergeMethod>;

export const DEFAULT_MERGE_METHOD: MergeMethod = "squash";

/** Result of a merge run (host → server); `merged`, `partially_merged`, `conflict` or `failed`. */
export const MergeOutcomeStatus = z.enum(["merged", "partially_merged", "conflict", "failed"]);
export type MergeOutcomeStatus = z.infer<typeof MergeOutcomeStatus>;

/** Maximum number of repositories per project that define a merge order. */
export const MERGE_ORDER_MAX = 100;

/** Merge settings of a project (FR-MERGE-04, FR-MERGE-03): order, method, whether members may merge and whether hello-orca merges itself. */
export const MergeSettings = z.object({
  /** Aliases in the order in which merging happens; repositories not named follow alphabetically. */
  mergeOrder: z.array(RepositoryAlias).max(MERGE_ORDER_MAX),
  mergeMethod: MergeMethod,
  /** Allows members to approve and merge change sets of their own jobs (default: no). */
  membersMayMerge: z.boolean(),
  /**
   * hello-orca merges finished change sets itself as soon as all PRs are mergeable and the checks are green (or there are none);
   * for plans only once the plan is complete. hello-orca reports conflicts and red checks in the chat (default: off).
   */
  autoMerge: z.boolean(),
});
export type MergeSettings = z.infer<typeof MergeSettings>;

export const UpdateMergeSettingsRequest = MergeSettings.refine((settings) => new Set(settings.mergeOrder).size === settings.mergeOrder.length, {
    error: "Each alias may appear only once in the merge order.",
    path: ["mergeOrder"],
  });
export type UpdateMergeSettingsRequest = z.output<typeof UpdateMergeSettingsRequest>;
export type UpdateMergeSettingsRequestInput = z.input<typeof UpdateMergeSettingsRequest>;

/**
 * Change set of a job (`GET .../jobs/:jobId` returns it). `canApprove` and `canResolveConflicts` apply to the
 * requesting user; the server checks again on execution.
 */
export const ChangeSet = z.object({
  id: z.uuid(),
  jobId: z.uuid(),
  status: ChangeSetStatus,
  mergeMethod: MergeMethod,
  approvedById: z.uuid().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: IsoTimestamp.nullable(),
  mergedAt: IsoTimestamp.nullable(),
  /** Error or note about the last merge run (English). */
  error: z.string().nullable(),
  /** Whether hello-orca can merge the change set: every changed repository has a pull request (otherwise "merge manually"). */
  mergeableByOrca: z.boolean(),
  /** Whether the requesting user may approve and merge (FR-MERGE-03); never agents. */
  canApprove: z.boolean(),
  /** Whether the requesting user may start a conflict job (like restart, FR-JOB-10). */
  canResolveConflicts: z.boolean(),
  /**
   * What the change set is waiting for or who decides, as a sentence for humans: "hello-orca merges automatically as soon as the plan
   * of #35 is done", "The coordinator is reviewing the approval (#52).". `null` if there is nothing to say.
   */
  autoMergeNote: z.string().nullable(),
});
export type ChangeSet = z.infer<typeof ChangeSet>;
