import { AgentRequestMessage, CoordinatorSettings, EditPlanRequest, Plan, planGraphProblem, ProposePlanInput, RequestJobInput, RetargetJobRequest, UpdateCoordinatorSettingsRequest } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { planTaskStates } from "../src/plans/plan-progress.service.js";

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

    it("Einstellungen: Freigabepflicht und Prompt", () => {
      expect(UpdateCoordinatorSettingsRequest.parse({ planApprovalRequired: false, prompt: "  Prompt  " })).toEqual({ planApprovalRequired: false, prompt: "Prompt" });
      expect(CoordinatorSettings.safeParse({ planApprovalRequired: true, prompt: "x", handle: "koordinator" }).success).toBe(true);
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
        createdAt: "2026-12-06T10:00:00.000Z",
        tasks: [{ key: "a", target: "code", targetName: "Code", instruction: "x", repositories: [], dependsOn: [], jobId: null, jobNumber: null, jobStatus: null, queueReason: null }],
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
