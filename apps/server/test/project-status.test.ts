import { describe, expect, it } from "vitest";
import { ago, effectiveJobLabel, type ProjectStatus, projectStatusText, type StatusJob } from "../src/plans/project-status.js";

const now = new Date("2026-12-08T12:00:00Z");

function job(overrides: Partial<StatusJob>): StatusJob {
  return {
    number: 1,
    agentHandle: "coder",
    coordinator: false,
    status: "succeeded",
    instruction: "Baue X",
    queueReason: null,
    activity: null,
    error: null,
    createdAt: new Date("2026-12-08T11:00:00Z"),
    finishedAt: new Date("2026-12-08T11:50:00Z"),
    retriedBy: null,
    closed: null,
    changeSet: null,
    pullRequests: [],
    ...overrides,
  };
}

function status(jobs: StatusJob[], overrides: Partial<ProjectStatus> = {}): ProjectStatus {
  return { now, totals: { succeeded: jobs.length }, jobs, omittedJobs: 0, plans: [], ...overrides };
}

describe("Projektstand für den Koordinator", () => {
  it("nennt relative Zeiten", () => {
    expect(ago(new Date("2026-12-08T11:59:50Z"), now)).toBe("gerade eben");
    expect(ago(new Date("2026-12-08T11:48:00Z"), now)).toBe("vor 12 Min.");
    expect(ago(new Date("2026-12-08T09:00:00Z"), now)).toBe("vor 3 Std.");
    expect(ago(new Date("2026-12-05T12:00:00Z"), now)).toBe("vor 3 Tagen");
  });

  it("zeigt Konflikt statt «erfolgreich» und erneut versuchte Fehlschläge als erledigt", () => {
    expect(effectiveJobLabel({ status: "succeeded", changeSet: { status: "conflict", error: null }, retriedBy: null, closed: null })).toContain("Konflikt");
    expect(effectiveJobLabel({ status: "succeeded", changeSet: { status: "merged", error: null }, retriedBy: null, closed: null })).toBe("erfolgreich");
    expect(effectiveJobLabel({ status: "failed", changeSet: null, retriedBy: 7, closed: null })).toBe("fehlgeschlagen, erneut versucht als #7");
  });

  it("meldet «alles durch», wenn nichts mehr offen ist", () => {
    const text = projectStatusText(status([job({ number: 2, changeSet: { status: "merged", error: null } }), job({ number: 1, status: "failed", retriedBy: 2 })]));
    expect(text).toContain("Fazit der Daten: Kein Job läuft oder wartet");
  });

  it("listet offene Jobs, PRs mit Checks und offene Pläne", () => {
    const text = projectStatusText(
      status(
        [
          job({ number: 4, status: "running", finishedAt: null, activity: "Liest login.ts" }),
          job({
            number: 3,
            changeSet: { status: "open", error: null },
            pullRequests: [{ alias: "web", number: 12, url: "https://github.com/o/web/pull/12", state: "open", checks: "passing", pushed: true, commitCount: 2 }],
          }),
        ],
        { plans: [{ summary: "Menü bauen", status: "executing", coordinatorJobNumber: 2, createdAt: new Date("2026-12-08T11:00:00Z"), closed: null, tasks: [{ key: "a", target: "coder", job: { number: 3, status: "succeeded" } }, { key: "b", target: "coder", job: { number: 4, status: "running" } }] }] },
      ),
    );
    expect(text).toContain("#4 @coder: läuft – gerade: Liest login.ts");
    expect(text).toContain("PR web#12 (offen, Checks grün) https://github.com/o/web/pull/12");
    expect(text).toContain("Change Set: wartet auf Freigabe");
    expect(text).toContain("Plan «Menü bauen» (Koordinator-Job #2, vor 1 Std.): läuft, 1 von 2 Teilaufgaben erledigt (a #3 erfolgreich, b #4 läuft)");
    expect(text).toContain("Offen sind noch #4, #3; offene Pläne: «Menü bauen» (läuft).");
  });

  it("zählt vom Koordinator geschlossene Jobs und Pläne nicht mehr als offen", () => {
    const text = projectStatusText(
      status(
        [
          job({ number: 31, changeSet: { status: "conflict", error: null }, closed: { reason: "Konflikt mit #34 gelöst, PR #117 gemergt." } }),
          job({ number: 26, status: "failed", closed: { reason: "Durch #27 ersetzt." } }),
          job({ number: 24, status: "cancelled", closed: { reason: "Bilder kamen mit #38." } }),
        ],
        { plans: [{ summary: "Bilder einbauen", status: "done", coordinatorJobNumber: 16, createdAt: new Date("2026-12-08T11:00:00Z"), closed: { reason: "Anders erledigt." }, tasks: [] }] },
      ),
    );
    expect(text).toContain("#26 @coder: geschlossen (war fehlgeschlagen): Durch #27 ersetzt.");
    expect(text).toContain("#31 @coder: geschlossen (war erfolgreich): Konflikt mit #34 gelöst, PR #117 gemergt.");
    expect(text).toContain("0 fehlgeschlagen ohne neuen Versuch, 0 mit Merge-Konflikt");
    expect(text).toContain("Plan «Bilder einbauen» (Koordinator-Job #16, vor 1 Std.): geschlossen (Anders erledigt.)");
    expect(text).toContain("Fazit der Daten: Kein Job läuft oder wartet");
  });
});
