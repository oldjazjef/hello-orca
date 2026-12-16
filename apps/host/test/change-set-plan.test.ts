import { describe, expect, it } from "vitest";
import { classifyPr, ghRepoOfPullRequest, summarizeChecks, GhPrUrl, GhPrView, GhMergedPrView, parseGhJson, prMergeArgv, prMergedViewArgv, prUrlOfBranchArgv, prViewArgv } from "../src/change-set-plan.js";

describe("Change set commands for gh (FR-MERGE-03, FR-CHAT-06)", () => {
  it("builds argument lists without a shell and with the merge method of the project setting", () => {
    expect(prViewArgv("o/r", 7)).toEqual(["gh", "pr", "view", "7", "--repo", "o/r", "--json", "state,mergeable,mergeStateStatus,statusCheckRollup"]);
    expect(prMergedViewArgv("o/r", 7)).toEqual(["gh", "pr", "view", "7", "--repo", "o/r", "--json", "state,mergeCommit"]);
    expect(prMergeArgv("o/r", 7, "rebase")).toEqual(["gh", "pr", "merge", "7", "--repo", "o/r", "--rebase", "--delete-branch=false"]);
    expect(prMergeArgv("o/r", 7, "merge")).toContain("--merge");
    expect(prUrlOfBranchArgv("o/r", "orca/job-3")).toEqual(["gh", "pr", "view", "orca/job-3", "--repo", "o/r", "--json", "url"]);
  });

  it("derives --repo from the address of a pull request", () => {
    expect(ghRepoOfPullRequest("https://github.com/o/r/pull/7")).toBe("o/r");
    expect(ghRepoOfPullRequest("https://ghe.example.com/team/app.v2/pull/12")).toBe("ghe.example.com/team/app.v2");
    expect(ghRepoOfPullRequest("https://github.com/o/r")).toBeUndefined();
    expect(ghRepoOfPullRequest("https://github.com/o/r/pull/7/files")).toBeUndefined();
    expect(ghRepoOfPullRequest("https://github.com/-o/r/pull/7")).toBeUndefined();
    expect(ghRepoOfPullRequest("http://github.com/o/r/pull/7")).toBeUndefined();
  });

  it("classifies an open, mergeable PR as ready", () => {
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" })).toEqual({
      prState: "open",
      mergeable: true,
      blocker: undefined,
      conflict: false,
      checks: "none",
    });
  });

  it("adopts the summary of the checks into the classification", () => {
    const failing = { status: "COMPLETED", conclusion: "FAILURE" };
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", statusCheckRollup: [failing] }).checks).toBe("failing");
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", statusCheckRollup: null }).checks).toBe("none");
  });

  it("detects conflicts by CONFLICTING or DIRTY", () => {
    expect(classifyPr({ state: "OPEN", mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }).conflict).toBe(true);
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "DIRTY" })).toMatchObject({ prState: "conflict", conflict: true });
  });

  it("names blocks by GitHub and still undetermined mergeability", () => {
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED" }).blocker).toContain("BLOCKED");
    expect(classifyPr({ state: "OPEN", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" })).toMatchObject({ prState: "open", mergeable: null });
  });

  it("classifies merged and closed PRs", () => {
    expect(classifyPr({ state: "MERGED", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" })).toMatchObject({ prState: "merged", blocker: "is already merged" });
    expect(classifyPr({ state: "CLOSED", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" })).toMatchObject({ prState: "closed" });
  });

  it("parses gh JSON only if it matches the schema", () => {
    expect(parseGhJson(GhPrView, '{"state":"OPEN","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","extra":1}')).toEqual({
      state: "OPEN",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
    });
    expect(parseGhJson(GhPrView, "no response")).toBeUndefined();
    expect(parseGhJson(GhPrView, '{"state":"DRAFT","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}')).toBeUndefined();
    expect(parseGhJson(GhPrView, "[]")).toBeUndefined();
    expect(parseGhJson(GhMergedPrView, '{"state":"MERGED","mergeCommit":null}')?.mergeCommit).toBeNull();
    expect(parseGhJson(GhMergedPrView, '{"state":"MERGED","mergeCommit":{"oid":"xyz"}}')).toBeUndefined();
    expect(parseGhJson(GhPrUrl, '{"url":"https://github.com/o/r/pull/9"}')?.url).toBe("https://github.com/o/r/pull/9");
    expect(parseGhJson(GhPrUrl, '{"url":"https://example.com/pull/9"}')).toBeUndefined();
  });
});

describe("summarizeChecks: summary of statusCheckRollup", () => {
  const run = (status: string, conclusion: string | null) => ({ status, conclusion });

  it("reports none without entries, also for null or a missing field", () => {
    expect(summarizeChecks([])).toBe("none");
    expect(summarizeChecks(null)).toBe("none");
    expect(summarizeChecks(undefined)).toBe("none");
  });

  it("reports passing if all entries are successful, neutral or skipped", () => {
    expect(summarizeChecks([run("COMPLETED", "SUCCESS"), run("COMPLETED", "NEUTRAL"), run("COMPLETED", "SKIPPED"), { state: "SUCCESS" }])).toBe("passing");
  });

  it("reports pending as long as a CheckRun or StatusContext is running", () => {
    expect(summarizeChecks([run("COMPLETED", "SUCCESS"), run("IN_PROGRESS", null)])).toBe("pending");
    expect(summarizeChecks([run("QUEUED", "")])).toBe("pending");
    expect(summarizeChecks([{ state: "PENDING" }])).toBe("pending");
    expect(summarizeChecks([{ state: "EXPECTED" }])).toBe("pending");
  });

  it("reports failing on failure, cancellation, timeout, required action and error status", () => {
    for (const conclusion of ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED"]) {
      expect(summarizeChecks([run("COMPLETED", conclusion)])).toBe("failing");
    }
    expect(summarizeChecks([{ state: "FAILURE" }])).toBe("failing");
    expect(summarizeChecks([{ state: "ERROR" }])).toBe("failing");
  });

  it("ranks failing higher than pending", () => {
    expect(summarizeChecks([run("IN_PROGRESS", null), run("COMPLETED", "FAILURE")])).toBe("failing");
  });

  it("writes values independent of upper/lower case", () => {
    expect(summarizeChecks([{ status: "completed", conclusion: "failure" }])).toBe("failing");
  });

  it("parses statusCheckRollup tolerantly: null, missing and unknown fields", () => {
    const base = { state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" };
    expect(GhPrView.safeParse({ ...base, statusCheckRollup: null }).success).toBe(true);
    expect(GhPrView.safeParse(base).success).toBe(true);
    const parsed = GhPrView.parse({ ...base, statusCheckRollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "x" }] });
    expect(summarizeChecks(parsed.statusCheckRollup)).toBe("passing");
  });
});
