import { describe, expect, it } from "vitest";
import { classifyPr, GhPrUrl, GhPrView, GhMergedPrView, parseGhJson, prMergeArgv, prMergedViewArgv, prUrlOfBranchArgv, prViewArgv } from "../src/change-set-plan.js";

describe("Change-Set-Befehle für gh (FR-MERGE-03, FR-CHAT-06)", () => {
  it("baut Argumentlisten ohne Shell und mit dem Merge-Verfahren der Projekteinstellung", () => {
    expect(prViewArgv(7)).toEqual(["gh", "pr", "view", "7", "--json", "state,mergeable,mergeStateStatus"]);
    expect(prMergedViewArgv(7)).toEqual(["gh", "pr", "view", "7", "--json", "state,mergeCommit"]);
    expect(prMergeArgv(7, "rebase")).toEqual(["gh", "pr", "merge", "7", "--rebase", "--delete-branch=false"]);
    expect(prMergeArgv(7, "merge")).toContain("--merge");
    expect(prUrlOfBranchArgv("orca/job-3")).toEqual(["gh", "pr", "view", "orca/job-3", "--json", "url"]);
  });

  it("stuft einen offenen, mergebaren PR als bereit ein", () => {
    expect(classifyPr({ state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" })).toEqual({
      prState: "open",
      mergeable: true,
      blocker: undefined,
      conflict: false,
    });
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
