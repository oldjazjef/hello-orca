import { AgentRequestMessage, CoordinatorSettings, EditPlanRequest, instructionWithTitle, Plan, PlanTaskInput, planGraphProblem, ProposePlanInput, RequestJobInput, RetargetJobRequest, UpdateCoordinatorSettingsRequest } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { coordinatorTeamPrompt } from "../src/plans/coordinator.js";
import { runnerCapacity } from "../src/jobs/job-scheduler.js";
import { planProgressText, planTaskStates } from "../src/plans/plan-progress.service.js";

const UUID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

function task(key: string, dependsOn: string[] = [], target = "code", instruction = `Task ${key}`) {
  return { key, target, instruction, repositories: [], dependsOn };
}

describe("Coordinator plans: schemas and rules (FR-KOOR-03, FR-MCP-04)", () => {
  describe("planGraphProblem", () => {
    it("accepts a plan without dependencies and a linear chain", () => {
      expect(planGraphProblem([task("a"), task("b")])).toBeUndefined();
      expect(planGraphProblem([task("a"), task("b", ["a"]), task("c", ["b"])])).toBeUndefined();
    });

    it("reports duplicate keys", () => {
      expect(planGraphProblem([task("a"), task("a")])).toContain("more than once");
    });

    it("reports unknown dependencies", () => {
      expect(planGraphProblem([task("a", ["x"])])).toContain("\"x\"");
    });

    it("reports dependencies on themselves", () => {
      expect(planGraphProblem([task("a", ["a"])])).toContain("depend on itself");
    });

    it("detects cycles, also over several steps", () => {
      expect(planGraphProblem([task("a", ["b"]), task("b", ["c"]), task("c", ["a"]), task("d")])).toContain("cycle");
    });
  });

  describe("ProposePlanInput", () => {
    const valid = { summary: "Build menu", tasks: [task("sprite", [], "graphics"), task("code", ["sprite"])] };

    it("accepts a valid plan", () => {
      expect(ProposePlanInput.parse(valid).tasks).toHaveLength(2);
    });

    it("requires 1 to 20 subtasks", () => {
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [] }).success).toBe(false);
      const many = Array.from({ length: 21 }, (_, index) => task(`t${String(index)}`));
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: many }).success).toBe(false);
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: many.slice(0, 20) }).success).toBe(true);
    });

    it("rejects cycles and unknown dependencies", () => {
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [task("a", ["b"]), task("b", ["a"])] }).success).toBe(false);
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [task("a", ["nowhere"])] }).success).toBe(false);
    });

    it("checks handles and repository aliases", () => {
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [task("a", [], "Code Team")] }).success).toBe(false);
      expect(ProposePlanInput.safeParse({ summary: "x", tasks: [{ ...task("a"), repositories: ["Game Client"] }] }).success).toBe(false);
    });

    it("belongs to the wire schema of the tool calls", () => {
      const message = { type: "agentRequest", jobId: UUID, requestId: UUID, call: { tool: "propose_plan", input: valid } };
      expect(AgentRequestMessage.parse(message).call.tool).toBe("propose_plan");
      const cyclic = { ...message, call: { tool: "propose_plan", input: { summary: "x", tasks: [task("a", ["b"]), task("b", ["a"])] } } };
      expect(AgentRequestMessage.safeParse(cyclic).success).toBe(false);
    });
  });

  describe("RequestJobInput and RetargetJobRequest", () => {
    it("sets dependsOnCurrent to false by default and checks the target", () => {
      expect(RequestJobInput.parse({ target: "graphics", instruction: "A sprite" })).toEqual({ target: "graphics", instruction: "A sprite", dependsOnCurrent: false });
      expect(RequestJobInput.safeParse({ target: "Graphics Team", instruction: "x" }).success).toBe(false);
      expect(RequestJobInput.safeParse({ target: "graphics", instruction: "  " }).success).toBe(false);
    });

    it("accepts a handle on redistribution", () => {
      expect(RetargetJobRequest.parse({ target: "Code" })).toEqual({ target: "code" });
      expect(RetargetJobRequest.safeParse({ target: "" }).success).toBe(false);
    });
  });

  describe("Plan view and settings", () => {
    it("editing requires a complete, acyclic plan", () => {
      expect(EditPlanRequest.safeParse({ tasks: [task("a")] }).success).toBe(true);
      expect(EditPlanRequest.safeParse({ tasks: [task("a", ["b"])] }).success).toBe(false);
      expect(EditPlanRequest.safeParse({ tasks: [task("a", ["b"]), task("b", ["a"])] }).success).toBe(false);
    });

    it("Settings: approval requirement, parallel jobs and prompt", () => {
      expect(UpdateCoordinatorSettingsRequest.parse({ planApprovalRequired: false, maxParallelJobs: 3, prompt: "  Prompt  " })).toEqual({
        planApprovalRequired: false,
        maxParallelJobs: 3,
        prompt: "Prompt",
        model: null,
        effort: null,
        providerId: null,
      });
      expect(UpdateCoordinatorSettingsRequest.parse({ planApprovalRequired: true, maxParallelJobs: 1, prompt: "x", model: " opus " }).model).toBe("opus");
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: true, maxParallelJobs: 1, prompt: "x", model: "-x" }).success).toBe(false);
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: false, maxParallelJobs: 0, prompt: "x" }).success).toBe(false);
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: false, maxParallelJobs: 9, prompt: "x" }).success).toBe(false);
      expect(UpdateCoordinatorSettingsRequest.safeParse({ planApprovalRequired: false, maxParallelJobs: 1.5, prompt: "x" }).success).toBe(false);
      expect(CoordinatorSettings.safeParse({ planApprovalRequired: true, maxParallelJobs: 3, prompt: "x", handle: "koordinator", capability: "claude", model: null, providerId: null }).success).toBe(true);
    });

    it("a plan has status, subtasks and permissions", () => {
      const plan = {
        id: UUID,
        projectId: UUID,
        coordinatorJobId: UUID,
        coordinatorJobNumber: 4,
        messageId: null,
        status: "proposed",
        summary: "Menu",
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
      expect(Plan.safeParse({ ...plan, status: "proposed-ish" }).success).toBe(false);
    });
  });

  describe("planTaskStates (FR-KOOR-05)", () => {
    it("marks waiting tasks behind a failed predecessor as blocked", () => {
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

    it("waits for successful predecessors, without a job a task stays open", () => {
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
    { key: "graphics", dependsOn: [], jobStatus: "succeeded" as const },
    { key: "code", dependsOn: [], jobStatus: "running" as const },
    { key: "assets", dependsOn: [], jobStatus: "assigned" as const },
    { key: "tests", dependsOn: ["code"], jobStatus: "queued" as const },
  ];
  const states = planTaskStates(facts);

  it("names finished, running and waiting subtasks in one line", () => {
    const text = planProgressText(
      [
        { key: "graphics", target: "codex", number: 1, jobStatus: "succeeded" },
        { key: "code", target: "coder", number: 2, jobStatus: "running" },
        { key: "assets", target: "artist", number: 3, jobStatus: "assigned" },
        { key: "tests", target: "coder", number: 4, jobStatus: "queued" },
      ],
      states,
    );
    expect(text).toBe("Progress: 1 of 4 subtasks done. Running now: code (@coder, Job #2), assets (@artist, Job #3). Waiting: tests.");
  });

  it("omits Running and Waiting when there is nothing to name", () => {
    const text = planProgressText([{ key: "a", target: "code", number: 1, jobStatus: "succeeded" }], planTaskStates([{ key: "a", dependsOn: [], jobStatus: "succeeded" }]));
    expect(text).toBe("Progress: 1 of 1 subtasks done.");
  });
});

describe("runnerCapacity", () => {
  it("takes the minimum of the project setting and the instance upper limit", () => {
    expect(runnerCapacity(3, 8)).toBe(3);
    expect(runnerCapacity(8, 2)).toBe(2);
    expect(runnerCapacity(undefined, 4)).toBe(4);
  });
});

describe("coordinatorTeamPrompt", () => {
  it("explains parallelism, dependsOn and the shared pull request of the plan", () => {
    const prompt = coordinatorTeamPrompt([], ["web"], 5);
    expect(prompt).toContain("up to 5 jobs at the same time");
    expect(prompt).toContain("dependsOn only");
    expect(prompt).toContain("a single pull request");
    expect(prompt).toContain("no pull request");
  });
});

describe("instructionWithTitle (title for humans)", () => {
  it("puts the title as the first line before the task", () => {
    expect(instructionWithTitle({ title: "Resolve conflict in PR 116", instruction: "- merge `origin/main`" })).toBe("Resolve conflict in PR 116\n\n- merge `origin/main`");
  });

  it("leaves the task unchanged without a title or with an existing title", () => {
    expect(instructionWithTitle({ instruction: "Do X" })).toBe("Do X");
    expect(instructionWithTitle({ title: "Do X", instruction: "Do X\n\nDetails" })).toBe("Do X\n\nDetails");
  });

  it("limits the title", () => {
    expect(PlanTaskInput.safeParse({ key: "a", target: "coder", title: "x".repeat(81), instruction: "y" }).success).toBe(false);
  });
});
