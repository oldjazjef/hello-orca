import type { JobReportMessage, MergeChangeSetMessage, MergeResultMessage, PrStatusMessage, RefreshChangeSetMessage } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { ChangeSetExecutor } from "../src/change-set-executor.js";
import { type Script, FakeGit } from "./fakes-job.js";
import { RUNNER_A, silentLogger } from "./fakes.js";

const JOB_ID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";
const CHANGE_SET_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02";
const SHA = "c".repeat(40);

/** Antworten von `gh` je PR-Nummer; fehlende Einträge gelten als gemergt bzw. erfolgreich. */
interface Fixture {
  readonly views?: Record<number, string | Script>;
  readonly mergeExit?: Record<number, Script>;
  readonly mergedView?: Record<number, string>;
}

function ghView(state: string, mergeable: string, mergeStateStatus = "CLEAN"): string {
  return JSON.stringify({ state, mergeable, mergeStateStatus });
}

/** Skript für `gh`: `pr view` liefert die Einstufung, `pr merge` gelingt oder scheitert je PR. */
function scriptFor(fixture: Fixture): (argv: readonly string[]) => Script {
  return (argv) => {
    if (argv[0] !== "gh" || argv[1] !== "pr") {
      return { exitCode: 0 };
    }
    const prNumber = Number(argv[3]);
    if (argv[2] === "merge") {
      return fixture.mergeExit?.[prNumber] ?? { exitCode: 0 };
    }
    if (argv.includes("state,mergeCommit")) {
      const merged = fixture.mergedView?.[prNumber];
      return { exitCode: merged === undefined ? 1 : 0, stdout: merged ?? "" };
    }
    const view = fixture.views?.[prNumber] ?? ghView("OPEN", "MERGEABLE");
    return typeof view === "string" ? { exitCode: 0, stdout: view } : view;
  };
}

function setup(fixture: Fixture = {}) {
  const git = new FakeGit(scriptFor(fixture));
  const executor = new ChangeSetExecutor({ git, logger: silentLogger() });
  const sent: JobReportMessage[] = [];
  return { git, executor, sent, send: (message: JobReportMessage) => sent.push(message) };
}

const SPECS = [
  { alias: "hello", prNumber: 7, url: "https://github.com/o/hello/pull/7", mergeOrder: 1 },
  { alias: "assets", prNumber: 8, url: "https://github.com/o/assets/pull/8", mergeOrder: 0 },
];

function mergeMessage(overrides: Partial<MergeChangeSetMessage> = {}): MergeChangeSetMessage {
  return { type: "mergeChangeSet", jobId: JOB_ID, changeSetId: CHANGE_SET_ID, runnerId: RUNNER_A, repositories: SPECS, method: "squash", ...overrides };
}

function resultOf(sent: readonly JobReportMessage[]): MergeResultMessage {
  const found = sent.find((message): message is MergeResultMessage => message.type === "mergeResult");
  if (found === undefined) {
    throw new Error("Kein mergeResult gesendet.");
  }
  return found;
}

/** Die `gh pr merge`-Aufrufe in der Reihenfolge, in der sie ausgeführt wurden (PR-Nummern). */
function mergedPrs(git: FakeGit): number[] {
  return git.calls.filter((call) => call.argv[0] === "gh" && call.argv[2] === "merge").map((call) => Number(call.argv[3]));
}

describe("ChangeSetExecutor: Merge (FR-MERGE-03/04)", () => {
  it("prüft alle PRs vor dem ersten Merge und mergt dann in Reihenfolge", async () => {
    const { git, executor, sent, send } = setup({ mergedView: { 7: JSON.stringify({ state: "MERGED", mergeCommit: { oid: SHA } }), 8: JSON.stringify({ state: "MERGED", mergeCommit: null }) } });
    await executor.merge(mergeMessage(), send);

    const firstMerge = git.calls.findIndex((call) => call.argv[2] === "merge");
    const views = git.calls.filter((call) => call.argv[2] === "view" && call.argv.includes("state,mergeable,mergeStateStatus,statusCheckRollup"));
    expect(views.map((call) => Number(call.argv[3]))).toEqual([8, 7]);
    expect(git.calls.slice(0, firstMerge).every((call) => call.argv[2] !== "merge")).toBe(true);
    expect(mergedPrs(git)).toEqual([8, 7]);
    const mergeCall = git.calls.find((call) => call.argv[2] === "merge");
    expect(mergeCall?.argv).toEqual(["gh", "pr", "merge", "8", "--repo", "o/assets", "--squash", "--delete-branch=false"]);
    // Kein Checkout, kein Volume des Runners und nie der Container des Agents: `gh` läuft allein im Sidecar.
    expect(git.calls.every((call) => call.runnerId === undefined && call.argv[0] === "gh")).toBe(true);

    const result = resultOf(sent);
    expect(result.status).toBe("merged");
    expect(result.error).toBeUndefined();
    expect(result.repositories).toEqual([
      { alias: "assets", prState: "merged", mergeable: null },
      { alias: "hello", prState: "merged", mergeable: null, mergeCommitSha: SHA },
    ]);
  });

  it("stoppt bei einem Konflikt, bevor etwas gemergt wird", async () => {
    const { git, executor, sent, send } = setup({ views: { 7: ghView("OPEN", "CONFLICTING", "DIRTY") } });
    await executor.merge(mergeMessage(), send);

    expect(mergedPrs(git)).toEqual([]);
    const result = resultOf(sent);
    expect(result.status).toBe("conflict");
    expect(result.error).toContain("«hello»");
    expect(result.error).toContain("Es wurde nichts gemergt.");
    expect(result.repositories.find((row) => row.alias === "hello")).toEqual({ alias: "hello", prState: "conflict", mergeable: false, checks: "none" });
    expect(result.repositories.find((row) => row.alias === "assets")?.prState).toBe("open");
  });

  it("mergt nichts, wenn GitHub einen PR blockiert (z. B. fehlende Pflichtprüfung)", async () => {
    const { git, executor, sent, send } = setup({ views: { 8: ghView("OPEN", "MERGEABLE", "BLOCKED") } });
    await executor.merge(mergeMessage(), send);

    expect(mergedPrs(git)).toEqual([]);
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("«assets» ist durch GitHub blockiert (BLOCKED)");
  });

  it("meldet partially_merged, wenn ein Merge nach dem ersten fehlschlägt, und stoppt dort", async () => {
    const { git, executor, sent, send } = setup({ mergeExit: { 7: { exitCode: 1, stderr: "Required status check is expected." } } });
    await executor.merge(mergeMessage(), send);

    expect(mergedPrs(git)).toEqual([8, 7]);
    const result = resultOf(sent);
    expect(result.status).toBe("partially_merged");
    expect(result.error).toContain("Merge von «hello» fehlgeschlagen");
    expect(result.error).toContain("Required status check is expected.");
    // Ohne Merge-Commit-Angabe bleibt der Eintrag ohne SHA; das Repository ohne Merge bleibt offen.
    expect(result.repositories).toEqual([
      { alias: "assets", prState: "merged", mergeable: null },
      { alias: "hello", prState: "open", mergeable: true, checks: "none" },
    ]);
  });

  it("meldet failed, wenn der erste Merge fehlschlägt, ohne dass etwas gemergt wurde", async () => {
    const { executor, sent, send } = setup({ mergeExit: { 8: { exitCode: 1, stderr: "not mergeable" } } });
    await executor.merge(mergeMessage(), send);
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("«assets»");
    expect(result.repositories.every((row) => row.prState !== "merged")).toBe(true);
  });

  it("wertet unerwartete gh-Antworten als Fehler, bevor gemergt wird", async () => {
    const { git, executor, sent, send } = setup({ views: { 8: "Ich bin keine JSON-Antwort" } });
    await executor.merge(mergeMessage(), send);
    expect(mergedPrs(git)).toEqual([]);
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("gh hat eine unerwartete Antwort geliefert.");
  });

  it("wertet eine Antwort mit fremdem Zustand (z. B. fehlendes Feld) als unerwartet", async () => {
    const { git, executor, sent, send } = setup({ views: { 7: JSON.stringify({ state: "OPEN" }), 8: ghView("OPEN", "MERGEABLE") } });
    await executor.merge(mergeMessage(), send);
    expect(mergedPrs(git)).toEqual([]);
    expect(resultOf(sent).repositories.find((row) => row.alias === "hello")?.error).toBe("gh hat eine unerwartete Antwort geliefert.");
  });

  it("meldet einen fehlgeschlagenen gh-Aufruf mit der Ausgabe des Befehls", async () => {
    const { executor, sent, send } = setup({ views: { 7: { exitCode: 4, stderr: "authentication required" } } });
    await executor.merge(mergeMessage(), send);
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("gh pr view fehlgeschlagen: authentication required");
  });

  it("lässt den Merge-Commit weg, wenn gh ihn nicht in erwarteter Form liefert", async () => {
    const { executor, sent, send } = setup({ mergedView: { 7: "kein json", 8: JSON.stringify({ state: "MERGED", mergeCommit: { oid: "zz" } }) } });
    await executor.merge(mergeMessage(), send);
    const result = resultOf(sent);
    expect(result.status).toBe("merged");
    expect(result.repositories.every((row) => row.mergeCommitSha === undefined)).toBe(true);
  });
});

describe("ChangeSetExecutor: Adresse des Repositories", () => {
  it("lehnt eine Adresse ab, die kein Pull Request ist, ohne gh zu starten", async () => {
    const { git, executor, sent, send } = setup();
    await executor.merge(mergeMessage({ repositories: [{ alias: "x", prNumber: 1, url: "https://example.com/nur/repo", mergeOrder: 0 }] }), send);
    expect(git.calls).toHaveLength(0);
    expect(resultOf(sent).status).toBe("failed");
  });

  it("leitet --repo auch für GitHub Enterprise mit Host ab", async () => {
    const { git, executor, send } = setup();
    await executor.refresh(
      { type: "refreshChangeSet", jobId: JOB_ID, changeSetId: CHANGE_SET_ID, runnerId: RUNNER_A, repositories: [{ alias: "x", prNumber: 4, url: "https://ghe.example.com/team/app/pull/4", mergeOrder: 0 }] },
      send,
    );
    expect(git.calls[0]?.argv).toContain("ghe.example.com/team/app");
  });
});

describe("ChangeSetExecutor: PR-Stand (FR-CHAT-06)", () => {
  it("meldet je Repository den Zustand und die Mergeability", async () => {
    const { git, executor, sent, send } = setup({ views: { 7: ghView("OPEN", "UNKNOWN"), 8: ghView("CLOSED", "UNKNOWN") } });
    const message: RefreshChangeSetMessage = { type: "refreshChangeSet", jobId: JOB_ID, changeSetId: CHANGE_SET_ID, runnerId: RUNNER_A, repositories: SPECS };
    await executor.refresh(message, send);

    expect(git.calls.some((call) => call.argv[2] === "merge")).toBe(false);
    const status = sent.find((item): item is PrStatusMessage => item.type === "prStatus");
    expect(status?.repositories).toEqual([
      { alias: "hello", prState: "open", mergeable: null, checks: "none" },
      { alias: "assets", prState: "closed", mergeable: null, checks: "none" },
    ]);
  });

  it("meldet einen PR mit Fehler als unbekannt und den Fehler im Bericht", async () => {
    const { executor, sent, send } = setup({ views: { 8: { exitCode: 1, stderr: "could not resolve" } } });
    await executor.refresh({ type: "refreshChangeSet", jobId: JOB_ID, changeSetId: CHANGE_SET_ID, runnerId: RUNNER_A, repositories: SPECS }, send);
    const status = sent.find((item): item is PrStatusMessage => item.type === "prStatus");
    expect(status?.repositories.find((row) => row.alias === "assets")).toMatchObject({ prState: "unknown" });
    expect(status?.repositories.find((row) => row.alias === "assets")?.error).toContain("could not resolve");
  });
});
