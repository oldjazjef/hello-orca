import { describe, expect, it } from "vitest";
import { hasUnmergedCommits, type PublishedRepository } from "../src/plans/start-gate.js";

const row = (overrides: Partial<PublishedRepository> = {}): PublishedRepository => ({
  alias: "hello",
  branch: "orca/plan-1",
  commitCount: 1,
  pullRequestUrl: "https://github.com/o/r/pull/1",
  prState: "open",
  ...overrides,
});

describe("hasUnmergedCommits", () => {
  it("is false without commits or repositories", () => {
    expect(hasUnmergedCommits([])).toBe(false);
    expect(hasUnmergedCommits([row({ commitCount: 0, pullRequestUrl: null, prState: null })])).toBe(false);
  });

  it("counts a shared pull request as merged as soon as one job's row says so", () => {
    expect(hasUnmergedCommits([row(), row({ prState: "merged" })])).toBe(false);
  });

  it("is true while a later pull request on the branch is open or closed unmerged", () => {
    const merged = row({ prState: "merged" });
    expect(hasUnmergedCommits([merged, row({ pullRequestUrl: "https://github.com/o/r/pull/2" })])).toBe(true);
    expect(hasUnmergedCommits([row({ prState: "closed" })])).toBe(true);
  });

  it("is true for commits without a pull request unless the branch has one", () => {
    const bare = row({ pullRequestUrl: null, prState: null });
    expect(hasUnmergedCommits([bare])).toBe(true);
    expect(hasUnmergedCommits([bare, row({ prState: "merged" })])).toBe(false);
  });
});
