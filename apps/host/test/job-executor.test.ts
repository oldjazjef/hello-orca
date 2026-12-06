import { describe, expect, it } from "vitest";
import type { CancelJobMessage, JobReportMessage } from "@orca/protocol";
import { type JobExecutor, JobExecutorStub } from "../src/job-executor.js";
import { assignment } from "./fakes-job.js";
import { RUNNER_A } from "./fakes.js";

const JOB_ID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

describe("JobExecutorStub", () => {
  it("meldet beim Zuweisen running und danach failed mit verständlichem Grund", async () => {
    const reports: JobReportMessage[] = [];
    await new JobExecutorStub().assign(assignment({ repositories: [] }), (update) => reports.push(update));
    expect(reports).toEqual([
      { type: "jobStatus", jobId: JOB_ID, status: "running" },
      { type: "jobStatus", jobId: JOB_ID, status: "failed", error: "Ausführung folgt in einem späteren Schritt" },
    ]);
  });

  it("tut beim Abbrechen nichts und meldet nichts", async () => {
    const cancel: CancelJobMessage = { type: "cancelJob", jobId: JOB_ID, runnerId: RUNNER_A };
    const executor: JobExecutor = new JobExecutorStub();
    await expect(executor.cancel(cancel)).resolves.toBeUndefined();
  });
});
