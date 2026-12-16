import { describe, expect, it } from "vitest";
import type { CancelJobMessage, JobReportMessage } from "@orca/protocol";
import { type JobExecutor, JobExecutorStub } from "../src/job-executor.js";
import { assignment } from "./fakes-job.js";
import { RUNNER_A } from "./fakes.js";

const JOB_ID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

describe("JobExecutorStub", () => {
  it("reports running on assigning and then failed with an understandable reason", async () => {
    const reports: JobReportMessage[] = [];
    await new JobExecutorStub().assign(assignment({ repositories: [] }), (update) => reports.push(update));
    expect(reports).toEqual([
      { type: "jobStatus", jobId: JOB_ID, status: "running" },
      { type: "jobStatus", jobId: JOB_ID, status: "failed", error: "Execution follows in a later step" },
    ]);
  });

  it("does nothing on cancelling and reports nothing", async () => {
    const cancel: CancelJobMessage = { type: "cancelJob", jobId: JOB_ID, runnerId: RUNNER_A };
    const executor: JobExecutor = new JobExecutorStub();
    await expect(executor.cancel(cancel)).resolves.toBeUndefined();
  });
});
