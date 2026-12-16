import {
  AssignJobMessage,
  AuditAction,
  ChangeSet,
  HostToServerMessage,
  JobDetail,
  JobRepository,
  MergeChangeSetMessage,
  MergeResultMessage,
  MergeSettings,
  PrStatusMessage,
  PubSubEvent,
  RefreshChangeSetMessage,
  ServerToHostMessage,
  UpdateMergeSettingsRequest,
} from "@orca/protocol";
import { describe, expect, it } from "vitest";

const jobId = "2f6a1c2e-7d1b-4c1e-9a55-0f1c2d3e4f51";
const changeSetId = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02";
const runnerId = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const sha = "a".repeat(40);

const spec = { alias: "game-client", prNumber: 7, url: "https://github.com/o/game-client/pull/7", mergeOrder: 0 };

describe("Change sets in the protocol (FR-MERGE-01..04)", () => {
  it("MergeChangeSetMessage carries order and method; unknown methods are rejected", () => {
    const message = { type: "mergeChangeSet", jobId, changeSetId, runnerId, repositories: [spec], method: "squash" };
    expect(ServerToHostMessage.safeParse(message).success).toBe(true);
    expect(MergeChangeSetMessage.parse(message).method).toBe("squash");
    expect(ServerToHostMessage.safeParse({ ...message, method: "fast-forward" }).success).toBe(false);
    expect(ServerToHostMessage.safeParse({ ...message, repositories: [] }).success).toBe(false);
    expect(ServerToHostMessage.safeParse({ ...message, repositories: [{ ...spec, prNumber: 0 }] }).success).toBe(false);
    expect(ServerToHostMessage.safeParse({ ...message, repositories: [{ ...spec, url: "no url" }] }).success).toBe(false);
  });

  it("RefreshChangeSetMessage is a server command with the same repositories", () => {
    const message = { type: "refreshChangeSet", jobId, changeSetId, runnerId, repositories: [spec] };
    expect(RefreshChangeSetMessage.parse(message).repositories).toHaveLength(1);
    expect(ServerToHostMessage.safeParse(message).success).toBe(true);
    expect(HostToServerMessage.safeParse(message).success).toBe(false);
  });

  it("PrStatusMessage and MergeResultMessage come from the host; SHAs must have 40 hex characters", () => {
    const status = {
      type: "prStatus",
      jobId,
      changeSetId,
      repositories: [{ alias: "game-client", prState: "open", mergeable: true }, { alias: "assets", prState: "unknown", error: "gh missing" }],
    };
    expect(HostToServerMessage.safeParse(status).success).toBe(true);
    expect(PrStatusMessage.parse(status).repositories[1]?.error).toBe("gh missing");
    expect(HostToServerMessage.safeParse({ ...status, repositories: [{ alias: "assets", prState: "merged-ish" }] }).success).toBe(false);

    const result = {
      type: "mergeResult",
      jobId,
      changeSetId,
      status: "partially_merged",
      error: "Merge of \"assets\" failed",
      repositories: [{ alias: "game-client", prState: "merged", mergeable: null, mergeCommitSha: sha }],
    };
    expect(HostToServerMessage.safeParse(result).success).toBe(true);
    expect(MergeResultMessage.parse(result).status).toBe("partially_merged");
    expect(HostToServerMessage.safeParse({ ...result, status: "merging" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...result, repositories: [{ alias: "game-client", prState: "merged", mergeCommitSha: "xyz" }] }).success).toBe(false);
  });

  it("assignJob carries the optional switch existingBranch for conflict jobs", () => {
    const base = {
      type: "assignJob",
      jobId,
      jobNumber: 9,
      projectId: runnerId,
      runnerId,
      branch: "orca/job-7",
      repositories: [{ alias: "hello", url: "https://example.com/hello.git", defaultBranch: "main" }],
      prompt: { team: "", agent: "", instruction: "Resolve conflict" },
      limits: { timeoutMs: 60_000, maxTurns: 5 },
      capability: "claude",
      permissions: { mode: "edit", allowedCommands: [] },
      commitTrailer: "Orca-Job: #9",
    };
    expect(AssignJobMessage.parse(base).existingBranch).toBeUndefined();
    expect(AssignJobMessage.parse({ ...base, existingBranch: true }).existingBranch).toBe(true);
    expect(AssignJobMessage.safeParse({ ...base, existingBranch: "ja" }).success).toBe(false);
  });

  it("assignJob optionally carries the branches of the predecessor jobs (baseBranches)", () => {
    const base = {
      type: "assignJob",
      jobId,
      jobNumber: 9,
      projectId: runnerId,
      runnerId,
      branch: "orca/job-9",
      repositories: [],
      prompt: { team: "", agent: "", instruction: "x" },
      limits: { timeoutMs: 60_000, maxTurns: 5 },
      capability: "claude",
      permissions: { mode: "edit", allowedCommands: [] },
      commitTrailer: "Orca-Job: #9",
    };
    expect(AssignJobMessage.parse(base).baseBranches).toBeUndefined();
    expect(AssignJobMessage.parse({ ...base, baseBranches: ["orca/job-7", "orca/job-8"] }).baseBranches).toEqual(["orca/job-7", "orca/job-8"]);
    expect(AssignJobMessage.safeParse({ ...base, baseBranches: [""] }).success).toBe(false);
  });

  it("pub/sub knows the merge and query events for the replica with the host socket", () => {
    expect(PubSubEvent.safeParse({ type: "hostMergeChangeSet", hostId: runnerId, jobId, changeSetId }).success).toBe(true);
    expect(PubSubEvent.safeParse({ type: "hostRefreshChangeSet", hostId: runnerId, jobId, changeSetId }).success).toBe(true);
  });

  it("Checks audit actions of the change set (FR-AUD-01/03)", () => {
    for (const action of ["change_set.approved", "change_set.merged", "change_set.merge_failed"]) {
      expect(AuditAction.safeParse(action).success).toBe(true);
    }
  });
});

describe("Change set responses and merge settings (FR-MERGE-03/04)", () => {
  const changeSet = {
    id: changeSetId,
    jobId,
    status: "open",
    mergeMethod: "squash",
    approvedById: null,
    approvedByName: null,
    approvedAt: null,
    mergedAt: null,
    error: null,
    mergeableByOrca: true,
    canApprove: false,
    canResolveConflicts: false,
    autoMergeNote: null,
  };

  it("ChangeSet and JobRepository describe PR state, order and error", () => {
    expect(ChangeSet.parse(changeSet).status).toBe("open");
    expect(ChangeSet.safeParse({ ...changeSet, status: "done" }).success).toBe(false);
    const repository = {
      alias: "hello",
      branch: "orca/job-3",
      pushed: true,
      commitCount: 1,
      pullRequestUrl: "https://github.com/o/r/pull/1",
      compareUrl: null,
      error: null,
      prNumber: 1,
      prState: "conflict",
      mergeable: false,
      mergeCommitSha: null,
      mergeError: "Conflict",
      mergeOrder: 1,
    };
    expect(JobRepository.parse(repository).prState).toBe("conflict");
    expect(JobDetail.safeParse({ ...repository, repositories: [], summaryLength: null, changeSet: null }).success).toBe(false);
  });

  it("MergeSettings: default method squash; order without duplicate aliases", () => {
    expect(MergeSettings.parse({ mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge: false }).membersMayMerge).toBe(false);
    expect(UpdateMergeSettingsRequest.safeParse({ mergeOrder: ["assets", "game-client"], mergeMethod: "rebase", membersMayMerge: true, autoMerge: false }).success).toBe(true);
    expect(UpdateMergeSettingsRequest.safeParse({ mergeOrder: ["assets", "assets"], mergeMethod: "squash", membersMayMerge: false, autoMerge: false }).success).toBe(false);
    expect(UpdateMergeSettingsRequest.safeParse({ mergeOrder: ["Assets!"], mergeMethod: "squash", membersMayMerge: false, autoMerge: false }).success).toBe(false);
    expect(UpdateMergeSettingsRequest.safeParse({ mergeOrder: [], mergeMethod: "ff", membersMayMerge: false, autoMerge: false }).success).toBe(false);
  });
});
