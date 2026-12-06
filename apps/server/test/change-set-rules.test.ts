import type { PullRequestState } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import {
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
