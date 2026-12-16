import { setLocale } from "../i18n/i18n";
import type { PlanStatus, PlanTaskView } from "@orca/protocol";
import { draftFromPlan, draftRequest, planStatusLabel, removeDraftTask, taskStatusText, type PlanDraftTask } from "./plan-card";

const PLAN_STATUSES: readonly PlanStatus[] = ["proposed", "approved", "rejected", "executing", "done", "failed"];

function task(overrides: Partial<PlanDraftTask> & { readonly key: string }): PlanDraftTask {
  return { target: "game-client", instruction: "Build the menu.", repositories: ["game-client"], dependsOn: [], ...overrides };
}

describe("Plan card (FR-KOOR-03/04)", () => {
  it("labels every plan state", () => {
    const labels = PLAN_STATUSES.map((status) => planStatusLabel(status));
    expect(new Set(labels).size).toBe(PLAN_STATUSES.length);
    expect(planStatusLabel("proposed")).toBe("Waiting for approval");
    expect(planStatusLabel("failed")).toBe("Failed");
  });

  it("shows subtasks without a job as not started yet", () => {
    const view: Pick<PlanTaskView, "jobNumber" | "jobStatus" | "changeSetStatus" | "queueReason"> = {
      jobNumber: null,
      jobStatus: null,
      changeSetStatus: null,
      queueReason: null,
    };
    expect(taskStatusText(view)).toBe("Not started yet");
  });

  it("shows job number, status and the reason for waiting", () => {
    expect(taskStatusText({ jobNumber: 7, jobStatus: "running", changeSetStatus: null, queueReason: null })).toBe("Job #7: Running");
    expect(taskStatusText({ jobNumber: 8, jobStatus: "queued", changeSetStatus: null, queueReason: "Waiting for #7" })).toBe(
      "Job #8: Queued (Waiting for #7)",
    );
  });

  it("copies the subtasks of a plan into the draft", () => {
    const view: PlanTaskView = {
      key: "a",
      target: "game-client",
      targetName: "Game-Client",
      instruction: "Menu",
      repositories: ["game-client"],
      dependsOn: [],
      jobId: null,
      jobNumber: null,
      jobStatus: null,
      changeSetStatus: null,
      queueReason: null,
    };
    expect(draftFromPlan({ tasks: [view] })).toEqual([
      { key: "a", target: "game-client", instruction: "Menu", repositories: ["game-client"], dependsOn: [] },
    ]);
  });

  it("removes a subtask and releases dependencies on it", () => {
    const tasks = [task({ key: "a" }), task({ key: "b", dependsOn: ["a"] })];
    expect(removeDraftTask(tasks, "a")).toEqual([task({ key: "b", dependsOn: [] })]);
  });

  it("checks the draft like the server and reports cycles", () => {
    const valid = draftRequest([task({ key: "a" }), task({ key: "b", dependsOn: ["a"] })]);
    expect(valid.ok).toBe(true);

    const cycle = draftRequest([task({ key: "a", dependsOn: ["b"] }), task({ key: "b", dependsOn: ["a"] })]);
    expect(cycle.ok).toBe(false);
  });

  it("reports an empty draft as invalid", () => {
    const empty = draftRequest([]);
    expect(empty).toEqual({ ok: false, error: "A plan needs at least one task." });
  });

  it("words draft problems in the active language", () => {
    const cycle = [task({ key: "a", dependsOn: ["b"] }), task({ key: "b", dependsOn: ["a"] })];
    expect(draftRequest(cycle)).toEqual({ ok: false, error: 'The plan\'s dependencies have a cycle (affected: "a").' });
    expect(draftRequest([task({ key: "a", instruction: "  " })])).toEqual({ ok: false, error: "The task is empty." });
    setLocale("de");
    try {
      expect(draftRequest([])).toEqual({ ok: false, error: "Ein Plan braucht mindestens eine Teilaufgabe." });
      expect(draftRequest([task({ key: "a", target: "Not valid!" })])).toEqual({ ok: false, error: "Ungültiges Handle." });
    } finally {
      setLocale("en");
    }
  });
});
