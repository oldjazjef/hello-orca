import type { PlanStatus, PlanTaskView } from "@orca/protocol";
import { draftFromPlan, draftRequest, planStatusLabel, removeDraftTask, taskStatusText, type PlanDraftTask } from "./plan-card";

const PLAN_STATUSES: readonly PlanStatus[] = ["proposed", "approved", "rejected", "executing", "done", "failed"];

function task(overrides: Partial<PlanDraftTask> & { readonly key: string }): PlanDraftTask {
  return { target: "game-client", instruction: "Baue das Menü.", repositories: ["game-client"], dependsOn: [], ...overrides };
}

describe("Plan-Karte (FR-KOOR-03/04)", () => {
  it("beschriftet jeden Plan-Zustand auf Deutsch", () => {
    const labels = PLAN_STATUSES.map((status) => planStatusLabel(status));
    expect(new Set(labels).size).toBe(PLAN_STATUSES.length);
    expect(planStatusLabel("proposed")).toBe("Wartet auf Freigabe");
    expect(planStatusLabel("failed")).toBe("Fehlgeschlagen");
  });

  it("zeigt Teilaufgaben ohne Job als noch nicht gestartet", () => {
    const view: Pick<PlanTaskView, "jobNumber" | "jobStatus" | "changeSetStatus" | "queueReason"> = {
      jobNumber: null,
      jobStatus: null,
      changeSetStatus: null,
      queueReason: null,
    };
    expect(taskStatusText(view)).toBe("Noch nicht gestartet");
  });

  it("zeigt Job-Nummer, Status und den Grund der Wartezeit", () => {
    expect(taskStatusText({ jobNumber: 7, jobStatus: "running", changeSetStatus: null, queueReason: null })).toBe("Job #7: Läuft");
    expect(taskStatusText({ jobNumber: 8, jobStatus: "queued", changeSetStatus: null, queueReason: "Wartet auf #7" })).toBe(
      "Job #8: In der Warteschlange (Wartet auf #7)",
    );
  });

  it("übernimmt die Teilaufgaben eines Plans in den Entwurf", () => {
    const view: PlanTaskView = {
      key: "a",
      target: "game-client",
      targetName: "Game-Client",
      instruction: "Menü",
      repositories: ["game-client"],
      dependsOn: [],
      jobId: null,
      jobNumber: null,
      jobStatus: null,
      changeSetStatus: null,
      queueReason: null,
    };
    expect(draftFromPlan({ tasks: [view] })).toEqual([
      { key: "a", target: "game-client", instruction: "Menü", repositories: ["game-client"], dependsOn: [] },
    ]);
  });

  it("entfernt eine Teilaufgabe und löst Abhängigkeiten von ihr", () => {
    const tasks = [task({ key: "a" }), task({ key: "b", dependsOn: ["a"] })];
    expect(removeDraftTask(tasks, "a")).toEqual([task({ key: "b", dependsOn: [] })]);
  });

  it("prüft den Entwurf wie der Server und meldet Zyklen", () => {
    const valid = draftRequest([task({ key: "a" }), task({ key: "b", dependsOn: ["a"] })]);
    expect(valid.ok).toBe(true);

    const cycle = draftRequest([task({ key: "a", dependsOn: ["b"] }), task({ key: "b", dependsOn: ["a"] })]);
    expect(cycle.ok).toBe(false);
  });

  it("meldet einen leeren Entwurf als ungültig", () => {
    const empty = draftRequest([]);
    expect(empty.ok).toBe(false);
  });
});
