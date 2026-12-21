import type { PullRequestState } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import {
  approvalStep,
  AUTO_MERGE_GIVE_UP_MS,
  autoMergeDecision,
  autoMergeGivenUp,
  changeSetMembers,
  changeSetStatusLabel,
  inMergeOrder,
  isReadyForApproval,
  mergeableByOrca,
  prStateLabel,
  pullRequestNumber,
  statusAfterMerge,
  statusAfterRefresh,
} from "../src/change-sets/change-set-rules.js";
import type { JobRepositoryRow } from "../src/db/schema.js";

function repo(alias: string, overrides: Partial<JobRepositoryRow> = {}): JobRepositoryRow {
  return {
    id: `00000000-0000-4000-8000-${alias.padEnd(12, "0").slice(0, 12)}`,
    jobId: "2f6a1c2e-7d1b-4c1e-9a55-0f1c2d3e4f51",
    alias,
    branch: "orca/job-3",
    pushed: true,
    commitCount: 1,
    pullRequestUrl: `https://github.com/o/${alias}/pull/4`,
    compareUrl: null,
    error: null,
    prNumber: 4,
    prState: "open",
    mergeable: true,
    checks: null,
    mergeCommitSha: null,
    mergeError: null,
    mergeOrder: null,
    ...overrides,
  };
}

describe("Change set rules (FR-MERGE-01..04)", () => {
  it("reads the PR number from the URL", () => {
    expect(pullRequestNumber("https://github.com/o/r/pull/7")).toBe(7);
    expect(pullRequestNumber("https://github.com/o/r/pull/7/")).toBe(7);
    expect(pullRequestNumber("https://github.com/o/r/compare/main...b")).toBeNull();
    expect(pullRequestNumber("https://github.com/o/r/pull/0")).toBeNull();
    expect(pullRequestNumber(null)).toBeNull();
  });

  it("consists only of pushed repositories and is only mergeable with a PR for all", () => {
    const rows = [repo("hello"), repo("docs", { pushed: false, commitCount: 0, pullRequestUrl: null, prNumber: null, prState: null, mergeable: null })];
    expect(changeSetMembers(rows).map((row) => row.alias)).toEqual(["hello"]);
    expect(mergeableByOrca(changeSetMembers(rows))).toBe(true);
    const compareOnly = [repo("hello", { prNumber: null, prState: null, pullRequestUrl: null, compareUrl: "https://github.com/o/hello/compare/main...b" })];
    expect(mergeableByOrca(compareOnly)).toBe(false);
    expect(mergeableByOrca([])).toBe(false);
  });

  it("sorts by the merge order; repositories not named follow alphabetically", () => {
    const rows = [repo("game-client"), repo("assets"), repo("docs"), repo("backend")];
    expect(inMergeOrder(rows, ["assets", "game-client"]).map((row) => row.alias)).toEqual(["assets", "game-client", "backend", "docs"]);
    expect(inMergeOrder(rows, []).map((row) => row.alias)).toEqual(["assets", "backend", "docs", "game-client"]);
  });

  it("is ready when all PRs are open and mergeable", () => {
    expect(isReadyForApproval([repo("hello"), repo("assets")])).toBe(true);
    expect(isReadyForApproval([repo("hello", { mergeable: null })])).toBe(false);
    expect(isReadyForApproval([repo("hello", { prState: "conflict", mergeable: false })])).toBe(false);
    expect(isReadyForApproval([repo("hello", { prNumber: null, prState: null, pullRequestUrl: null })])).toBe(false);
  });

  it("determines the status after an update; running merges stay unchanged", () => {
    expect(statusAfterRefresh("open", [repo("a", { prState: "conflict" })], true)).toBe("conflict");
    expect(statusAfterRefresh("open", [repo("a", { prState: "closed" })], true)).toBe("closed");
    expect(statusAfterRefresh("failed", [repo("a")], true)).toBe("open");
    expect(statusAfterRefresh("open", [repo("a", { prState: "merged" })], true)).toBe("merged");
    expect(statusAfterRefresh("partially_merged", [repo("a", { prState: "merged" }), repo("b")], true)).toBe("partially_merged");
    expect(statusAfterRefresh("merging", [repo("a", { prState: "conflict" })], true)).toBe("merging");
    expect(statusAfterRefresh("approved", [repo("a")], true)).toBe("approved");
  });

  it("takes over the outcome of a merge run and labels states in English", () => {
    expect(statusAfterMerge("partially_merged")).toBe("partially_merged");
    const states: PullRequestState[] = ["open", "merged", "closed", "conflict", "unknown"];
    expect(states.map(prStateLabel)).toEqual(["open", "merged", "closed", "conflict", "unknown"]);
    expect(changeSetStatusLabel("partially_merged")).toBe("partly merged");
    expect(prStateLabel(null)).toBe("no pull request");
  });
});

describe("autoMergeDecision: auto-merge of an open change set", () => {
  it("merges with mergeable PRs and green checks, without checks or with an unknown check state (older host)", () => {
    expect(autoMergeDecision([repo("a", { checks: "passing" }), repo("b", { checks: "none" })], null)).toEqual({ kind: "merge" });
    expect(autoMergeDecision([repo("a", { checks: null })], null)).toEqual({ kind: "merge" });
  });

  it("waits as long as checks are running or the mergeability is unknown", () => {
    expect(autoMergeDecision([repo("a", { checks: "pending" })], null)).toMatchObject({ kind: "wait", until: "github" });
    expect(autoMergeDecision([repo("a", { mergeable: null })], null)).toMatchObject({ kind: "wait", until: "github" });
    expect(autoMergeDecision([repo("a", { prState: "unknown", mergeable: null })], null)).toMatchObject({ kind: "wait" });
  });

  it("blocks on a conflict, red checks, a closed or merged PR and a missing PR", () => {
    expect(autoMergeDecision([repo("hello", { prState: "conflict", mergeable: false })], null)).toEqual({ kind: "blocked", reason: "\"hello\" has a merge conflict" });
    expect(autoMergeDecision([repo("hello", { mergeable: false })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("hello", { checks: "failing" })], null)).toEqual({ kind: "blocked", reason: "checks in \"hello\" are red" });
    expect(autoMergeDecision([repo("hello", { prState: "closed", mergeable: null })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("hello", { prState: "merged", mergeable: null })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("hello", { prNumber: null, prState: null })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([], null)).toMatchObject({ kind: "blocked" });
  });

  it("puts blocks before waiting: a conflict in one repository, checks running in the other", () => {
    expect(autoMergeDecision([repo("a", { checks: "pending" }), repo("b", { prState: "conflict", mergeable: false })], null).kind).toBe("blocked");
    expect(autoMergeDecision([repo("a", { checks: "failing" }), repo("b", { mergeable: null })], null).kind).toBe("blocked");
  });

  it("follows the plan's state for plans", () => {
    expect(autoMergeDecision([repo("a")], "done")).toEqual({ kind: "merge" });
    expect(autoMergeDecision([repo("a")], "executing")).toMatchObject({ kind: "wait", until: "plan" });
    expect(autoMergeDecision([repo("a", { prState: "conflict", mergeable: false })], "executing")).toMatchObject({ kind: "wait", until: "plan" });
    expect(autoMergeDecision([repo("a")], "failed")).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("a", { checks: "failing" })], "done")).toMatchObject({ kind: "blocked" });
  });

  it("gives up after two hours since creation", () => {
    const created = new Date("2026-01-01T10:00:00Z");
    expect(autoMergeGivenUp(created, new Date(created.getTime() + AUTO_MERGE_GIVE_UP_MS - 1))).toBe(false);
    expect(autoMergeGivenUp(created, new Date(created.getTime() + AUTO_MERGE_GIVE_UP_MS))).toBe(true);
  });
});

describe("Auto-merge and hello-orca's verify loop", () => {
  const member = { alias: "app", prNumber: 7, prState: "open" as const, mergeable: true, checks: "none" as const };

  it("blocks when the latest checks on the branch stayed red and merges when they are green or absent", () => {
    expect(autoMergeDecision([member], null, { ok: false, command: "pnpm run test" })).toEqual({ kind: "blocked", reason: 'hello-orca\'s checks "pnpm run test" stayed red' });
    expect(autoMergeDecision([member], null, { ok: true, command: "pnpm run test" })).toEqual({ kind: "merge" });
    expect(autoMergeDecision([member], null)).toEqual({ kind: "merge" });
  });
});

describe("Approval without auto-merge", () => {
  const ready = (checks: JobRepositoryRow["checks"]): JobRepositoryRow => repo("web", { prState: "open", mergeable: true, checks });
  const facts = { members: [ready("passing")], planStatus: null, verify: null, humansWrote: false, givenUp: false };

  it("asks the human directly if checks are green and nothing needs judgement", () => {
    expect(approvalStep(facts)).toBe("human");
    expect(approvalStep({ ...facts, planStatus: "done" })).toBe("human");
    // hello-orca's own verify loop counts for repositories without CI.
    expect(approvalStep({ ...facts, members: [ready("none")], verify: { ok: true, command: "npm test" } })).toBe("human");
  });

  it("waits for running checks and a running plan, but not forever", () => {
    expect(approvalStep({ ...facts, members: [ready("pending")] })).toBe("wait");
    expect(approvalStep({ ...facts, members: [ready("pending")], givenUp: true })).toBe("coordinator");
    expect(approvalStep({ ...facts, planStatus: "executing", givenUp: true })).toBe("wait");
  });

  it("lets the coordinator look at everything else", () => {
    expect(approvalStep({ ...facts, members: [ready("failing")] })).toBe("coordinator");
    expect(approvalStep({ ...facts, members: [ready("none")] })).toBe("coordinator");
    expect(approvalStep({ ...facts, members: [ready(null)] })).toBe("coordinator");
    expect(approvalStep({ ...facts, verify: { ok: false, command: null } })).toBe("coordinator");
    expect(approvalStep({ ...facts, planStatus: "failed" })).toBe("coordinator");
    expect(approvalStep({ ...facts, humansWrote: true })).toBe("coordinator");
  });
});
