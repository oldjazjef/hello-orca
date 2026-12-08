import { RECOVERY_MAX_ATTEMPTS } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { giveUpText, recoveryDecision, recoveryInstruction, tail } from "../src/jobs/job-recovery.js";
import { planProgressText, planTaskStates } from "../src/plans/plan-progress.service.js";

const failed = { status: "failed", coordinator: false, error: "Test rot", attempts: 0, awaited: true, recovering: false };

describe("Fehlerbehandlung durch den Koordinator", () => {
  it("startet nur für fehlgeschlagene gewöhnliche Jobs, auf die etwas wartet", () => {
    expect(recoveryDecision(failed)).toBe("start");
    expect(recoveryDecision({ ...failed, status: "cancelled" })).toBe("skip");
    expect(recoveryDecision({ ...failed, coordinator: true })).toBe("skip");
    expect(recoveryDecision({ ...failed, awaited: false })).toBe("skip");
    expect(recoveryDecision({ ...failed, recovering: true })).toBe("skip");
    expect(recoveryDecision({ ...failed, error: "Nutzungslimit erreicht" })).toBe("skip");
  });

  it("gibt nach der Höchstzahl an Versuchen an einen Menschen ab", () => {
    expect(recoveryDecision({ ...failed, attempts: RECOVERY_MAX_ATTEMPTS - 1 })).toBe("start");
    expect(recoveryDecision({ ...failed, attempts: RECOVERY_MAX_ATTEMPTS })).toBe("give_up");
    expect(giveUpText({ number: 7, agentHandle: "dev", waitingJobNumbers: [8, 9] })).toContain("Darauf warten: #8, #9.");
  });

  it("kürzt lange Ausgaben auf ihr Ende und nennt im Auftrag Fehler, Ausgabe und Wartende", () => {
    expect(tail("abcdef", 4)).toBe("…def");
    const text = recoveryInstruction({ number: 7, agentHandle: "dev", instruction: "Baue X", error: "Exit 1", lastOutput: "npm test rot", planTaskKey: "api", waitingJobNumbers: [8], attempt: 1 });
    expect(text).toContain("Job #7 (@dev, Plan-Schritt api) ist fehlgeschlagen");
    expect(text).toContain("Auf diesen Job warten: #8.");
    expect(text).toContain("Exit 1");
    expect(text).toContain("npm test rot");
    expect(text).toContain("Baue X");
  });

  it("ein fehlgeschlagener Plan-Schritt in Reparatur hält den Plan offen und steht im Fortschritt", () => {
    const tasks = [
      { key: "a", dependsOn: [], jobStatus: "failed" as const, recovering: true, target: "dev", number: 3 },
      { key: "b", dependsOn: ["a"], jobStatus: "queued" as const, target: "dev", number: 4 },
    ];
    const states = planTaskStates(tasks);
    expect(states.get("a")).toBe("pending");
    expect(states.get("b")).toBe("pending");
    expect(planProgressText(tasks, states)).toContain("Fehlgeschlagen, der Koordinator kümmert sich: a (Job #3).");
    const without = planTaskStates(tasks.map((task) => ({ ...task, recovering: false })));
    expect(without.get("b")).toBe("blocked");
  });
});
