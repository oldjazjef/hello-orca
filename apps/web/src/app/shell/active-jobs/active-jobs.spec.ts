import { activeJobItems, applyJobUpdate, attentionCount } from "./active-jobs";
import { activeJob, TEST_PROJECT_ID as PROJECT } from "./active-jobs-test-helpers";

const NOW = Date.parse("2026-12-16T10:30:00.000Z");

const names = new Map([[PROJECT, "Spiel"]]);

describe("applyJobUpdate", () => {
  it("ersetzt offene Jobs, hängt neue an und entfernt abgeschlossene oder geschlossene", () => {
    const first = activeJob({ id: "00000000-0000-4000-8000-000000000001" });
    const second = activeJob({ id: "00000000-0000-4000-8000-000000000002", status: "queued" });
    let list = applyJobUpdate([], first);
    list = applyJobUpdate(list, second);
    expect(list.map((job) => job.id)).toEqual([first.id, second.id]);
    list = applyJobUpdate(list, { ...first, activity: "Schreibt Tests" });
    expect(list.find((job) => job.id === first.id)?.activity).toBe("Schreibt Tests");
    list = applyJobUpdate(list, { ...first, status: "succeeded" });
    expect(list.map((job) => job.id)).toEqual([second.id]);
    list = applyJobUpdate(list, { ...second, closedAt: "2026-12-16T10:20:00.000Z" });
    expect(list).toEqual([]);
  });

  it("lässt die Liste unverändert, wenn ein unbekannter Job endet", () => {
    const list = [activeJob({})];
    expect(applyJobUpdate(list, activeJob({ id: "00000000-0000-4000-8000-000000000009", status: "failed" }))).toBe(list);
  });
});

describe("activeJobItems", () => {
  it("stellt Jobs, die auf dich warten, zuoberst, dann laufende, dann wartende", () => {
    const queued = activeJob({ id: "00000000-0000-4000-8000-000000000001", status: "queued", startedAt: null, createdAt: "2026-12-16T09:00:00.000Z" });
    const running = activeJob({ id: "00000000-0000-4000-8000-000000000002" });
    const waiting = activeJob({ id: "00000000-0000-4000-8000-000000000003", status: "waiting_for_input", createdAt: "2026-12-16T10:10:00.000Z" });
    const items = activeJobItems([queued, running, waiting], names, NOW);
    expect(items.map((item) => [item.state, item.badge])).toEqual([
      ["attention", "Wartet auf dich"],
      ["running", undefined],
      ["queued", undefined],
    ]);
    expect(items[1]).toMatchObject({ projectName: "Spiel", detail: "Liest README.md", duration: "25 Min." });
    // Vor dem Start zählt die Wartezeit seit dem Anlegen.
    expect(items[2]?.duration).toBe("1 Std. 30 Min.");
    expect(attentionCount(items)).toBe(1);
  });

  it("hebt eine nötige Anmeldung hervor und lässt Jobs unbekannter Projekte weg", () => {
    const login = activeJob({ status: "queued", waitingForLogin: { hostId: "00000000-0000-4000-8000-000000000005", hostName: "Mini", provider: "claude" } });
    const foreign = activeJob({ id: "00000000-0000-4000-8000-000000000004", projectId: "00000000-0000-4000-8000-000000000006" });
    const items = activeJobItems([login, foreign], names, NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ state: "attention", badge: "Anmeldung nötig", detail: "Mini ist abgemeldet" });
  });
});
