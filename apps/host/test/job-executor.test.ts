import { describe, expect, it } from "vitest";
import type { AssignJobMessage, CancelJobMessage } from "@orca/protocol";
import { type JobExecutor, type JobStatusReport, JobExecutorStub } from "../src/job-executor.js";
import { PROJECT, RUNNER_A } from "./fakes.js";

const JOB_ID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

function assignment(): AssignJobMessage {
  return {
    type: "assignJob",
    jobId: JOB_ID,
    jobNumber: 142,
    projectId: PROJECT,
    runnerId: RUNNER_A,
    branch: "orca/job-142",
    repositories: [],
    prompt: { team: "Team", agent: "Agent", instruction: "Auftrag" },
  };
}

describe("JobExecutorStub", () => {
  it("meldet beim Zuweisen running und danach failed mit verständlichem Grund", async () => {
    const reports: JobStatusReport[] = [];
    await new JobExecutorStub().assign(assignment(), (update) => reports.push(update));
    expect(reports).toEqual([
      { jobId: JOB_ID, status: "running" },
      { jobId: JOB_ID, status: "failed", error: "Ausführung folgt in einem späteren Schritt" },
    ]);
  });

  it("tut beim Abbrechen nichts und meldet nichts", async () => {
    const cancel: CancelJobMessage = { type: "cancelJob", jobId: JOB_ID, runnerId: RUNNER_A };
    const executor: JobExecutor = new JobExecutorStub();
    await expect(executor.cancel(cancel)).resolves.toBeUndefined();
  });
});
