import { applyRunUpdate, compactDuration, runGroups } from "./runs";
import { sidebarJob, TEST_PROJECT_ID as PROJECT, testId } from "./runs-test-helpers";

const NOW = Date.parse("2026-12-16T10:30:00.000Z");
const names = new Map([[PROJECT, "Spiel"]]);

function grouped(jobs: Parameters<typeof runGroups>[0]) {
  const groups = runGroups(jobs, names, NOW);
  return Object.fromEntries(groups.map((group) => [group.key, group.items.map((item) => item.job.number)]));
}

describe("runGroups", () => {
  it("teilt in Aktiv, Inaktiv und Gelöst wie in Claude", () => {
    const jobs = [
      sidebarJob({ id: testId(1), number: 1 }),
      sidebarJob({ id: testId(2), number: 2, status: "waiting_for_input", createdAt: "2026-12-16T10:20:00.000Z" }),
      sidebarJob({ id: testId(3), number: 3, status: "queued", startedAt: null, createdAt: "2026-12-16T10:25:00.000Z" }),
      // Wartet seit Tagen: inaktiv.
      sidebarJob({ id: testId(4), number: 4, status: "queued", startedAt: null, createdAt: "2026-12-08T10:00:00.000Z" }),
      // Wartet auf einen Vorgänger, der noch nicht fertig ist: inaktiv.
      sidebarJob({ id: testId(5), number: 5, status: "queued", startedAt: null, createdAt: "2026-12-16T10:29:00.000Z", dependsOnJobIds: [testId(4)] }),
      sidebarJob({ id: testId(6), number: 6, status: "succeeded", changeSetStatus: "open", finishedAt: "2026-12-16T09:00:00.000Z" }),
      sidebarJob({ id: testId(7), number: 7, status: "failed", error: "Zeitlimit", finishedAt: "2026-12-16T08:00:00.000Z" }),
      sidebarJob({ id: testId(8), number: 8, status: "succeeded", changeSetStatus: "merged", finishedAt: "2026-12-16T07:00:00.000Z" }),
      sidebarJob({ id: testId(9), number: 9, status: "failed", closedAt: "2026-12-16T09:30:00.000Z", finishedAt: "2026-12-16T06:00:00.000Z" }),
      sidebarJob({ id: testId(10), number: 10, status: "cancelled", finishedAt: "2026-12-16T05:00:00.000Z" }),
    ];
    // Was auf dich wartet zuerst; Inaktiv und Gelöst neueste zuerst.
    expect(grouped(jobs)).toEqual({ active: [2, 1, 3], inactive: [5, 6, 7, 4], resolved: [8, 9, 10] });
  });

  it("zeigt Titel, Projekt und Agent, Stand, Zeit und Hinweise", () => {
    const [active, inactive] = runGroups(
      [
        sidebarJob({ id: testId(1), number: 1, waitingForLogin: { hostId: testId(9), hostName: "Mini", provider: "claude" }, status: "queued" }),
        sidebarJob({ id: testId(2), number: 2, status: "succeeded", changeSetStatus: "open", finishedAt: "2026-12-15T10:30:00.000Z", pullRequests: [{ number: 67, url: "https://github.com/o/r/pull/67", state: "open" }] }),
      ],
      names,
      NOW,
    );
    expect(active?.items[0]).toMatchObject({ title: "Mach das Login schöner", meta: "Spiel · Coder #1", badge: "Anmeldung nötig", detail: "Mini ist abgemeldet", attention: true, time: "25 Min." });
    expect(inactive?.items[0]).toMatchObject({ detail: "PR offen, wartet auf Freigabe", time: "vor 1 Tg.", icon: "open" });
    expect(inactive?.items[0]?.pullRequests.map((pr) => pr.number)).toEqual([67]);
  });
});

describe("applyRunUpdate", () => {
  it("ersetzt Jobs, behält ihre Pull Requests und verdrängt ältere Versuche", () => {
    const pr = { number: 5, url: "https://github.com/o/r/pull/5", state: "open" as const };
    const first = sidebarJob({ id: testId(1), number: 1, pullRequests: [pr] });
    let list = applyRunUpdate([first], { ...first, status: "succeeded" });
    expect(list[0]).toMatchObject({ status: "succeeded", pullRequests: [pr] });
    const retry = sidebarJob({ id: testId(2), number: 1, attempt: 2, status: "queued" });
    list = applyRunUpdate(list, retry);
    expect(list.map((job) => job.id)).toEqual([testId(2)]);
    // Ein verspätetes Ereignis zum alten Versuch ändert nichts mehr.
    expect(applyRunUpdate(list, first)).toBe(list);
  });
});

describe("compactDuration", () => {
  it("rundet auf Minuten, Stunden und Tage", () => {
    expect(compactDuration(20_000)).toBe("< 1 Min.");
    expect(compactDuration(4 * 60_000)).toBe("4 Min.");
    expect(compactDuration(3 * 3_600_000 + 5 * 60_000)).toBe("3 Std.");
    expect(compactDuration(192 * 3_600_000)).toBe("8 Tg.");
  });
});
