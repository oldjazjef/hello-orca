import { describe, expect, it } from "vitest";
import { classifyPr, ghRepoOfPullRequest, summarizeChecks, GhPrUrl, GhPrView, GhMergedPrView, parseGhJson, prMergeArgv, prMergedViewArgv, prUrlOfBranchArgv, prViewArgv } from "../src/change-set-plan.js";

describe("Change-Set-Befehle für gh (FR-MERGE-03, FR-CHAT-06)", () => {
  it("baut Argumentlisten ohne Shell und mit dem Merge-Verfahren der Projekteinstellung", () => {
    expect(prViewArgv("o/r", 7)).toEqual(["gh", "pr", "view", "7", "--repo", "o/r", "--json", "state,mergeable,mergeStateStatus,statusCheckRollup"]);
    expect(prMergedViewArgv("o/r", 7)).toEqual(["gh", "pr", "view", "7", "--repo", "o/r", "--json", "state,mergeCommit"]);
    expect(prMergeArgv("o/r", 7, "rebase")).toEqual(["gh", "pr", "merge", "7", "--repo", "o/r", "--rebase", "--delete-branch=false"]);
    expect(prMergeArgv("o/r", 7, "merge")).toContain("--merge");
    expect(prUrlOfBranchArgv("o/r", "orca/job-3")).toEqual(["gh", "pr", "view", "orca/job-3", "--repo", "o/r", "--json", "url"]);
  });

  it("leitet --repo aus der Adresse eines Pull Requests ab", () => {
    expect(ghRepoOfPullRequest("https://github.com/o/r/pull/7")).toBe("o/r");
    expect(ghRepoOfPullRequest("https://ghe.example.com/team/app.v2/pull/12")).toBe("ghe.example.com/team/app.v2");
    expect(ghRepoOfPullRequest("https://github.com/o/r")).toBeUndefined();
    expect(ghRepoOfPullRequest("https://github.com/o/r/pull/7/files")).toBeUndefined();
    expect(ghRepoOfPullRequest("https://github.com/-o/r/pull/7")).toBeUndefined();
    expect(ghRepoOfPullRequest("http://github.com/o/r/pull/7")).toBeUndefined();
  });

  it("stuft einen offenen, mergebaren PR als bereit ein", () => {
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" })).toEqual({
      prState: "open",
      mergeable: true,
      blocker: undefined,
      conflict: false,
      checks: "none",
    });
  });

  it("übernimmt die Zusammenfassung der Checks in die Einstufung", () => {
    const failing = { status: "COMPLETED", conclusion: "FAILURE" };
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", statusCheckRollup: [failing] }).checks).toBe("failing");
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", statusCheckRollup: null }).checks).toBe("none");
  });

  it("erkennt Konflikte an CONFLICTING oder DIRTY", () => {
    expect(classifyPr({ state: "OPEN", mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }).conflict).toBe(true);
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "DIRTY" })).toMatchObject({ prState: "conflict", conflict: true });
  });

  it("nennt Blockaden durch GitHub und noch ungeklärte Mergeability", () => {
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED" }).blocker).toContain("BLOCKED");
    expect(classifyPr({ state: "OPEN", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" })).toMatchObject({ prState: "open", mergeable: null });
  });

  it("stuft gemergte und geschlossene PRs ein", () => {
    expect(classifyPr({ state: "MERGED", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" })).toMatchObject({ prState: "merged", blocker: "ist bereits gemergt" });
    expect(classifyPr({ state: "CLOSED", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" })).toMatchObject({ prState: "closed" });
  });

  it("parst gh-JSON nur, wenn es dem Schema entspricht", () => {
    expect(parseGhJson(GhPrView, '{"state":"OPEN","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","extra":1}')).toEqual({
      state: "OPEN",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
    });
    expect(parseGhJson(GhPrView, "keine Antwort")).toBeUndefined();
    expect(parseGhJson(GhPrView, '{"state":"ENTWURF","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}')).toBeUndefined();
    expect(parseGhJson(GhPrView, "[]")).toBeUndefined();
    expect(parseGhJson(GhMergedPrView, '{"state":"MERGED","mergeCommit":null}')?.mergeCommit).toBeNull();
    expect(parseGhJson(GhMergedPrView, '{"state":"MERGED","mergeCommit":{"oid":"xyz"}}')).toBeUndefined();
    expect(parseGhJson(GhPrUrl, '{"url":"https://github.com/o/r/pull/9"}')?.url).toBe("https://github.com/o/r/pull/9");
    expect(parseGhJson(GhPrUrl, '{"url":"https://example.com/pull/9"}')).toBeUndefined();
  });
});

describe("summarizeChecks: Zusammenfassung von statusCheckRollup", () => {
  const run = (status: string, conclusion: string | null) => ({ status, conclusion });

  it("meldet none ohne Einträge, auch bei null oder fehlendem Feld", () => {
    expect(summarizeChecks([])).toBe("none");
    expect(summarizeChecks(null)).toBe("none");
    expect(summarizeChecks(undefined)).toBe("none");
  });

  it("meldet passing, wenn alle Einträge erfolgreich, neutral oder übersprungen sind", () => {
    expect(summarizeChecks([run("COMPLETED", "SUCCESS"), run("COMPLETED", "NEUTRAL"), run("COMPLETED", "SKIPPED"), { state: "SUCCESS" }])).toBe("passing");
  });

  it("meldet pending, solange ein CheckRun oder StatusContext läuft", () => {
    expect(summarizeChecks([run("COMPLETED", "SUCCESS"), run("IN_PROGRESS", null)])).toBe("pending");
    expect(summarizeChecks([run("QUEUED", "")])).toBe("pending");
    expect(summarizeChecks([{ state: "PENDING" }])).toBe("pending");
    expect(summarizeChecks([{ state: "EXPECTED" }])).toBe("pending");
  });

  it("meldet failing bei Fehlschlag, Abbruch, Zeitüberschreitung, nötiger Aktion und Fehlerstatus", () => {
    for (const conclusion of ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED"]) {
      expect(summarizeChecks([run("COMPLETED", conclusion)])).toBe("failing");
    }
    expect(summarizeChecks([{ state: "FAILURE" }])).toBe("failing");
    expect(summarizeChecks([{ state: "ERROR" }])).toBe("failing");
  });

  it("stuft failing höher ein als pending", () => {
    expect(summarizeChecks([run("IN_PROGRESS", null), run("COMPLETED", "FAILURE")])).toBe("failing");
  });

  it("schreibt Werte unabhängig von der Gross-/Kleinschreibung", () => {
    expect(summarizeChecks([{ status: "completed", conclusion: "failure" }])).toBe("failing");
  });

  it("parst statusCheckRollup tolerant: null, fehlend und unbekannte Felder", () => {
    const base = { state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" };
    expect(GhPrView.safeParse({ ...base, statusCheckRollup: null }).success).toBe(true);
    expect(GhPrView.safeParse(base).success).toBe(true);
    const parsed = GhPrView.parse({ ...base, statusCheckRollup: [{ __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "x" }] });
    expect(summarizeChecks(parsed.statusCheckRollup)).toBe("passing");
  });
});
