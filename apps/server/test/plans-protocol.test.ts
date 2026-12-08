import { AgentRequestMessage, CoordinatorSettings, EditPlanRequest, instructionWithTitle, Plan, PlanTaskInput, planGraphProblem, ProposePlanInput, RequestJobInput, RetargetJobRequest, UpdateCoordinatorSettingsRequest } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { coordinatorTeamPrompt } from "../src/plans/coordinator.js";
import { runnerCapacity } from "../src/jobs/job-scheduler.js";
import { planProgressText, planTaskStates } from "../src/plans/plan-progress.service.js";

const UUID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

function task(key: string, dependsOn: string[] = [], target = "code", instruction = `Auftrag ${key}`) {
  return { key, target, instruction, repositories: [], dependsOn };
}

describe("Koordinator-Pläne: Schemas und Regeln (FR-KOOR-03, FR-MCP-04)", () => {
  describe("planGraphProblem", () => {
    it("akzeptiert einen Plan ohne Abhängigkeiten und eine lineare Kette", () => {
      expect(planGraphProblem([task("a"), task("b")])).toBeUndefined();
      expect(planGraphProblem([task("a"), task("b", ["a"]), task("c", ["b"])])).toBeUndefined();
    });

    it("meldet doppelte Schlüssel", () => {
      expect(planGraphProblem([task("a"), task("a")])).toContain("mehrfach");
    });

    it("meldet unbekannte Abhängigkeiten", () => {
      expect(planGraphProblem([task("a", ["x"])])).toContain("«x»");
    });

    it("meldet Abhängigkeiten von sich selbst", () => {
      expect(planGraphProblem([task("a", ["a"])])).toContain("von sich selbst");
    });

    it("erkennt Zyklen, auch über mehrere Schritte", () => {
      expect(planGraphProblem([task("a", ["b"]), task("b", ["c"]), task("c", ["a"]), task("d")])).toContain("Zyklus");
    });
  });

  describe("ProposePlanInput", () => {
    const valid = { summary: "Menü bauen", tasks: [task("sprite", [], "grafik"), task("code", ["sprite"])] };

    it("akzeptiert einen gültigen Plan", () => {
      expect(ProposePlanInput.parse(valid).tasks).toHaveLength(2);
    });

    it("verlangt 1 bis 20 Teilaufgaben", () => {
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [] }).success).toBe(false);
      const many = Array.from({ length: 21 }, (_, index) => task(`t${String(index)}`));
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: many }).success).toBe(false);
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: many.slice(0, 20) }).success).toBe(true);
    });

    it("lehnt Zyklen und unbekannte Abhängigkeiten ab", () => {
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [task("a", ["b"]), task("b", ["a"])] }).success).toBe(false);
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [task("a", ["nirgends"])] }).success).toBe(false);
    });

    it("prüft Handles und Repository-Aliasse", () => {
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [task("a", [], "Code Team")] }).success).toBe(false);
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [{ ...task("a"), repositories: ["Game Client"] }] }).success).toBe(false);
    });

    it("gehört zum Wire-Schema der Werkzeugaufrufe", () => {
      const message = { type: "agentRequest", jobId: UUID, requestId: UUID, call: { tool: "propose_plan", input: valid } };
      expect(AgentRequestMessage.parse(message).call.tool).toBe("propose_plan");
      const cyclic = { ...message, call: { tool: "propose_plan", input: { summary: "x", tasks: [task("a", ["b"]), task("b", ["a"])] } } };
      expect(AgentRequestMessage.safeParse(cyclic).success).toBe(false);
    });
  });

  describe("RequestJobInput und RetargetJobRequest", () => {
    it("setzt dependsOnCurrent standardmässig auf false und prüft das Ziel", () => {
      expect(RequestJobInput.parse({ target: "grafik", instruction: "Ein Sprite" })).toEqual({ target: "grafik", instruction: "Ein Sprite", dependsOnCurrent: false });
      expect(RequestJobInput.safeParse({ target: "Grafik Team", instruction: "x" }).success).toBe(false);
      expect(RequestJobInput.safeParse({ target: "grafik", instruction: "  " }).success).toBe(false);
    });

    it("akzeptiert ein Handle beim Umverteilen", () => {
      expect(RetargetJobRequest.parse({ target: "Code" })).toEqual({ target: "code" });
      expect(RetargetJobRequest.safeParse({ target: "" }).success).toBe(false);
    });
  });

  describe("Plan-Ansicht und Einstellungen", () => {
    it("bearbeiten verlangt einen vollständigen, azyklischen Plan", () => {
      expect(EditPlanRequest.safeParse({ tasks: [task("a")] }).success).toBe(true);
      expect(EditPlanRequest.safeParse({ tasks: [task("a", ["b"])] }).success).toBe(false);
      expect(EditPlanRequest.safeParse({ tasks: [task("a", ["b"]), task("b", ["a"])] }).success).toBe(false);
    });

    it("Einstellungen: Freigabepflicht, parallele Jobs und Prompt", () => {
      expect(UpdateCoordinatorSettingsRequest.parse({ planApprovalRequired: false, maxParallelJobs: 3, prompt: "  Prompt  " })).toEqual({
        planApprovalRequired: false,
        maxParallelJobs: 3,
        prompt: "Prompt",
        model: null,
      });
      expect(UpdateCoordinatorSettingsRequest.parse({ planApprovalRequired: true, maxParallelJobs: 1, prompt: "x", model: " opus " }).model).toBe("opus");
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: true, maxParallelJobs: 1, prompt: "x", model: "-x" }).success).toBe(false);
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: false, maxParallelJobs: 0, prompt: "x" }).success).toBe(false);
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: false, maxParallelJobs: 9, prompt: "x" }).success).toBe(false);
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: false, maxParallelJobs: 1.5, prompt: "x" }).success).toBe(false);
      expect(CoordinatorSettings.safeParse({ planApprovalRequired: true, maxParallelJobs: 3, prompt: "x", handle: "koordinator", capability: "claude", model: null }).success).toBe(true);
    });

    it("ein Plan hat Status, Teilaufgaben und Rechte", () => {
      const plan = {
        id: UUID,
        projectId: UUID,
        coordinatorJobId: UUID,
        coordinatorJobNumber: 4,
        messageId: null,
        status: "proposed",
        summary: "Menü",
        requestedByName: "Ada",
        approvedByName: null,
        approvedAt: null,
        closedAt: null,
        closeReason: null,
        createdAt: "2026-12-06T10:00:00.000Z",
        tasks: [{ key: "a", target: "code", targetName: "Code", instruction: "x", repositories: [], dependsOn: [], jobId: null, jobNumber: null, jobStatus: null, changeSetStatus: null, queueReason: null }],
        canEdit: true,
        canApprove: true,
      };
      expect(Plan.parse(plan).status).toBe("proposed");
      expect(Plan.safeParse({ ...plan, status: "geprüft" }).success).toBe(false);
    });
  });

  describe("planTaskStates (FR-KOOR-05)", () => {
    it("markiert wartende Aufgaben hinter einem fehlgeschlagenen Vorgänger als blockiert", () => {
      const states = planTaskStates([
        { key: "a", dependsOn: [], jobStatus: "failed" },
        { key: "b", dependsOn: ["a"], jobStatus: "queued" },
        { key: "c", dependsOn: ["b"], jobStatus: "queued" },
        { key: "d", dependsOn: [], jobStatus: "running" },
      ]);
      expect(states.get("a")).toBe("failed");
      expect(states.get("b")).toBe("blocked");
      expect(states.get("c")).toBe("blocked");
      expect(states.get("d")).toBe("pending");
    });

    it("wartet auf erfolgreiche Vorgänger, ohne Job bleibt eine Aufgabe offen", () => {
      const states = planTaskStates([
        { key: "a", dependsOn: [], jobStatus: "succeeded" },
        { key: "b", dependsOn: ["a"], jobStatus: "queued" },
        { key: "c", dependsOn: [], jobStatus: null },
      ]);
      expect(states.get("b")).toBe("pending");
      expect(states.get("c")).toBe("pending");
    });
  });
});

describe("planProgressText", () => {
  const facts = [
    { key: "grafik", dependsOn: [], jobStatus: "succeeded" as const },
    { key: "code", dependsOn: [], jobStatus: "running" as const },
    { key: "assets", dependsOn: [], jobStatus: "assigned" as const },
    { key: "tests", dependsOn: ["code"], jobStatus: "queued" as const },
  ];
  const states = planTaskStates(facts);

  it("nennt erledigte, laufende und wartende Teilaufgaben in einer Zeile", () => {
    const text = planProgressText(
      [
        { key: "grafik", target: "codex", number: 1, jobStatus: "succeeded" },
        { key: "code", target: "coder", number: 2, jobStatus: "running" },
        { key: "assets", target: "grafiker", number: 3, jobStatus: "assigned" },
        { key: "tests", target: "coder", number: 4, jobStatus: "queued" },
      ],
      states,
    );
    expect(text).toBe("Fortschritt: 1 von 4 Teilaufgaben fertig. Läuft gerade: code (@coder, Job #2), assets (@grafiker, Job #3). Wartet: tests.");
  });

  it("lässt Läuft und Wartet weg, wenn es nichts zu nennen gibt", () => {
    const text = planProgressText([{ key: "a", target: "code", number: 1, jobStatus: "succeeded" }], planTaskStates([{ key: "a", dependsOn: [], jobStatus: "succeeded" }]));
    expect(text).toBe("Fortschritt: 1 von 1 Teilaufgaben fertig.");
  });
});

describe("runnerCapacity", () => {
  it("nimmt das Minimum aus Projekt-Einstellung und Instanz-Obergrenze", () => {
    expect(runnerCapacity(3, 8)).toBe(3);
    expect(runnerCapacity(8, 2)).toBe(2);
    expect(runnerCapacity(undefined, 4)).toBe(4);
  });
});

describe("coordinatorTeamPrompt", () => {
  it("erklärt Parallelität, dependsOn und den gemeinsamen Pull Request des Plans", () => {
    const prompt = coordinatorTeamPrompt([], ["web"], 5);
    expect(prompt).toContain("bis zu 5 Jobs gleichzeitig");
    expect(prompt).toContain("dependsOn nur");
    expect(prompt).toContain("einem einzigen Pull Request");
    expect(prompt).toContain("keinen Pull Request");
  });
});

describe("instructionWithTitle (Titel für Menschen)", () => {
  it("stellt den Titel als erste Zeile vor den Auftrag", () => {
    expect(instructionWithTitle({ title: "Konflikt in PR 116 lösen", instruction: "- `origin/main` mergen" })).toBe("Konflikt in PR 116 lösen\n\n- `origin/main` mergen");
  });

  it("lässt den Auftrag ohne Titel oder mit schon vorhandenem Titel unverändert", () => {
    expect(instructionWithTitle({ instruction: "Mach X" })).toBe("Mach X");
    expect(instructionWithTitle({ title: "Mach X", instruction: "Mach X\n\nDetails" })).toBe("Mach X\n\nDetails");
  });

  it("begrenzt den Titel", () => {
    expect(PlanTaskInput.safeParse({ key: "a", target: "coder", title: "x".repeat(81), instruction: "y" }).success).toBe(false);
  });
});
