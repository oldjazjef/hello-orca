import { RECOVERY_MAX_ATTEMPTS } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { giveUpText, isApprovalText, isTemporaryError, recoveryDecision, recoveryInstruction, tail } from "../src/jobs/job-recovery.js";
import { planProgressText, planTaskStates } from "../src/plans/plan-progress.service.js";

const failed = { status: "failed", coordinator: false, error: "Test red", attempts: 0, awaited: true, recovering: false };

describe("Error handling by the coordinator", () => {
  it("starts only for failed ordinary jobs that something is waiting for", () => {
    expect(recoveryDecision(failed)).toBe("start");
    expect(recoveryDecision({ ...failed, status: "cancelled" })).toBe("skip");
    expect(recoveryDecision({ ...failed, coordinator: true })).toBe("skip");
    expect(recoveryDecision({ ...failed, awaited: false })).toBe("skip");
    expect(recoveryDecision({ ...failed, recovering: true })).toBe("skip");
    expect(recoveryDecision({ ...failed, error: "Usage limit reached" })).toBe("skip");
  });

  it("restarts once without an analysis on a clearly temporary error", () => {
    const vanished = "Time limit of 60 seconds exceeded; the host reported no result.";
    expect(recoveryDecision({ ...failed, error: vanished })).toBe("restart");
    expect(recoveryDecision({ ...failed, error: vanished, attempts: 1 })).toBe("start");
    expect(isTemporaryError("API Error: 529 overloaded_error")).toBe(true);
    expect(isTemporaryError("read ECONNRESET")).toBe(true);
    expect(isTemporaryError("The job's time limit was exceeded.")).toBe(false);
    expect(isTemporaryError("Test red")).toBe(false);
    expect(isTemporaryError(null)).toBe(false);
    // The output of red checks belongs to the project's own tests.
    expect(isTemporaryError('The checks "npm test" stayed red.\nconnect ECONNREFUSED 127.0.0.1:5432')).toBe(false);
  });

  it("recognizes an approval in words only if the message says nothing else", () => {
    for (const text of ["ja", "Yes!", "ok, merge", "Passt.", "looks good", "ja bitte mergen", "👍"]) {
      expect(isApprovalText(text), text).toBe(true);
    }
    for (const text of ["", "aus", "bitte", "ok?", "ja, aber der Titel ist falsch", "gut, mach noch einen Test", "nicht mergen", "ok ok ok ok ok"]) {
      expect(isApprovalText(text), text).toBe(false);
    }
  });

  it("hands over to a human after the maximum number of attempts", () => {
    expect(recoveryDecision({ ...failed, attempts: RECOVERY_MAX_ATTEMPTS - 1 })).toBe("start");
    expect(recoveryDecision({ ...failed, attempts: RECOVERY_MAX_ATTEMPTS })).toBe("give_up");
    expect(giveUpText({ number: 7, agentHandle: "dev", waitingJobNumbers: [8, 9] })).toContain("Waiting for it: #8, #9.");
  });

  it("shortens long outputs to their end and names error, output and waiters in the task", () => {
    expect(tail("abcdef", 4)).toBe("…def");
    const text = recoveryInstruction({ number: 7, agentHandle: "dev", instruction: "Build X", error: "Exit 1", lastOutput: "npm test red", planTaskKey: "api", waitingJobNumbers: [8], attempt: 1 });
    expect(text).toContain("Job #7 (@dev, plan step api) failed");
    expect(text).toContain("Waiting for this job: #8.");
    expect(text).toContain("Exit 1");
    expect(text).toContain("npm test red");
    expect(text).toContain("Build X");
  });

  it("a failed plan step under repair keeps the plan open and appears in the progress", () => {
    const tasks = [
      { key: "a", dependsOn: [], jobStatus: "failed" as const, recovering: true, target: "dev", number: 3 },
      { key: "b", dependsOn: ["a"], jobStatus: "queued" as const, target: "dev", number: 4 },
    ];
    const states = planTaskStates(tasks);
    expect(states.get("a")).toBe("pending");
    expect(states.get("b")).toBe("pending");
    expect(planProgressText(tasks, states)).toContain("Failed, the coordinator is taking care of it: a (Job #3).");
    const without = planTaskStates(tasks.map((task) => ({ ...task, recovering: false })));
    expect(without.get("b")).toBe("blocked");
  });
});
