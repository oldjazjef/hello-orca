import type { PullRequestState } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import {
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

describe("Change-Set-Regeln (FR-MERGE-01..04)", () => {
  it("liest die PR-Nummer aus der URL", () => {
    expect(pullRequestNumber("https://github.com/o/r/pull/7")).toBe(7);
    expect(pullRequestNumber("https://github.com/o/r/pull/7/")).toBe(7);
    expect(pullRequestNumber("https://github.com/o/r/compare/main...b")).toBeNull();
    expect(pullRequestNumber("https://github.com/o/r/pull/0")).toBeNull();
    expect(pullRequestNumber(null)).toBeNull();
  });

  it("besteht nur aus gepushten Repositories und ist nur mit PR für alle mergebar", () => {
    const rows = [repo("hello"), repo("docs", { pushed: false, commitCount: 0, pullRequestUrl: null, prNumber: null, prState: null, mergeable: null })];
    expect(changeSetMembers(rows).map((row) => row.alias)).toEqual(["hello"]);
    expect(mergeableByOrca(changeSetMembers(rows))).toBe(true);
    const compareOnly = [repo("hello", { prNumber: null, prState: null, pullRequestUrl: null, compareUrl: "https://github.com/o/hello/compare/main...b" })];
    expect(mergeableByOrca(compareOnly)).toBe(false);
    expect(mergeableByOrca([])).toBe(false);
  });

  it("sortiert nach der Merge-Reihenfolge; nicht genannte Repositories folgen alphabetisch", () => {
    const rows = [repo("game-client"), repo("assets"), repo("docs"), repo("backend")];
    expect(inMergeOrder(rows, ["assets", "game-client"]).map((row) => row.alias)).toEqual(["assets", "game-client", "backend", "docs"]);
    expect(inMergeOrder(rows, []).map((row) => row.alias)).toEqual(["assets", "backend", "docs", "game-client"]);
  });

  it("ist bereit, wenn alle PRs offen und mergebar sind", () => {
    expect(isReadyForApproval([repo("hello"), repo("assets")])).toBe(true);
    expect(isReadyForApproval([repo("hello", { mergeable: null })])).toBe(false);
    expect(isReadyForApproval([repo("hello", { prState: "conflict", mergeable: false })])).toBe(false);
    expect(isReadyForApproval([repo("hello", { prNumber: null, prState: null, pullRequestUrl: null })])).toBe(false);
  });

  it("bestimmt den Status nach einer Aktualisierung; laufende Merges bleiben unverändert", () => {
    expect(statusAfterRefresh("open", [repo("a", { prState: "conflict" })], true)).toBe("conflict");
    expect(statusAfterRefresh("open", [repo("a", { prState: "closed" })], true)).toBe("closed");
    expect(statusAfterRefresh("failed", [repo("a")], true)).toBe("open");
    expect(statusAfterRefresh("open", [repo("a", { prState: "merged" })], true)).toBe("merged");
    expect(statusAfterRefresh("partially_merged", [repo("a", { prState: "merged" }), repo("b")], true)).toBe("partially_merged");
    expect(statusAfterRefresh("merging", [repo("a", { prState: "conflict" })], true)).toBe("merging");
    expect(statusAfterRefresh("approved", [repo("a")], true)).toBe("approved");
  });

  it("übernimmt den Ausgang eines Merge-Laufs und beschriftet Zustände auf Deutsch", () => {
    expect(statusAfterMerge("partially_merged")).toBe("partially_merged");
    const states: PullRequestState[] = ["open", "merged", "closed", "conflict", "unknown"];
    expect(states.map(prStateLabel)).toEqual(["offen", "gemergt", "geschlossen", "Konflikt", "unbekannt"]);
    expect(changeSetStatusLabel("partially_merged")).toBe("teilweise gemergt");
    expect(prStateLabel(null)).toBe("kein Pull Request");
  });
});

describe("autoMergeDecision: Auto-Merge eines offenen Change Sets", () => {
  it("mergt bei mergebaren PRs mit grünen Checks, ohne Checks oder mit unbekanntem Stand der Checks (älterer Host)", () => {
    expect(autoMergeDecision([repo("a", { checks: "passing" }), repo("b", { checks: "none" })], null)).toEqual({ kind: "merge" });
    expect(autoMergeDecision([repo("a", { checks: null })], null)).toEqual({ kind: "merge" });
  });

  it("wartet, solange Checks laufen oder die Mergeability unbekannt ist", () => {
    expect(autoMergeDecision([repo("a", { checks: "pending" })], null)).toMatchObject({ kind: "wait", until: "github" });
    expect(autoMergeDecision([repo("a", { mergeable: null })], null)).toMatchObject({ kind: "wait", until: "github" });
    expect(autoMergeDecision([repo("a", { prState: "unknown", mergeable: null })], null)).toMatchObject({ kind: "wait" });
  });

  it("blockiert bei Konflikt, roten Checks, geschlossenem oder gemergtem PR und fehlendem PR", () => {
    expect(autoMergeDecision([repo("hello", { prState: "conflict", mergeable: false })], null)).toEqual({ kind: "blocked", reason: "«hello» hat einen Merge-Konflikt" });
    expect(autoMergeDecision([repo("hello", { mergeable: false })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("hello", { checks: "failing" })], null)).toEqual({ kind: "blocked", reason: "Checks in «hello» sind rot" });
    expect(autoMergeDecision([repo("hello", { prState: "closed", mergeable: null })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("hello", { prState: "merged", mergeable: null })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("hello", { prNumber: null, prState: null })], null)).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([], null)).toMatchObject({ kind: "blocked" });
  });

  it("stellt Blockaden vor das Warten: Konflikt in einem Repository, Checks laufen im anderen", () => {
    expect(autoMergeDecision([repo("a", { checks: "pending" }), repo("b", { prState: "conflict", mergeable: false })], null).kind).toBe("blocked");
    expect(autoMergeDecision([repo("a", { checks: "failing" }), repo("b", { mergeable: null })], null).kind).toBe("blocked");
  });

  it("richtet sich bei Plänen nach dem Stand des Plans", () => {
    expect(autoMergeDecision([repo("a")], "done")).toEqual({ kind: "merge" });
    expect(autoMergeDecision([repo("a")], "executing")).toMatchObject({ kind: "wait", until: "plan" });
    expect(autoMergeDecision([repo("a", { prState: "conflict", mergeable: false })], "executing")).toMatchObject({ kind: "wait", until: "plan" });
    expect(autoMergeDecision([repo("a")], "failed")).toMatchObject({ kind: "blocked" });
    expect(autoMergeDecision([repo("a", { checks: "failing" })], "done")).toMatchObject({ kind: "blocked" });
  });

  it("gibt nach zwei Stunden seit der Erstellung auf", () => {
    const created = new Date("2026-01-01T10:00:00Z");
    expect(autoMergeGivenUp(created, new Date(created.getTime() + AUTO_MERGE_GIVE_UP_MS - 1))).toBe(false);
    expect(autoMergeGivenUp(created, new Date(created.getTime() + AUTO_MERGE_GIVE_UP_MS))).toBe(true);
  });
});
