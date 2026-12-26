import { z } from "zod";
import { AgentEffort, OptionalAgentEffort, OptionalAgentModel } from "./models.js";
import { ChangeSetStatus } from "./change-sets.js";
import { JobStatus } from "./host.js";
import { PlanTaskInput, planGraphProblem } from "./plan-tools.js";
import { HANDLE_PATTERN, IsoTimestamp } from "./workspaces.js";

// Coordinator plans (FR-KOOR-02..05): view of a plan in the chat, editing before approval, project
// settings and reassigning a waiting job. The tool schemas (`propose_plan`, `request_job`) are in
// `plan-tools.ts` so that the wire part can be included without a cycle.

export * from "./plan-tools.js";

/** State of a plan (FR-KOOR-03): `proposed` waits for approval; `executing` is running; `done`/`failed` at the end. */
export const PlanStatus = z.enum(["proposed", "approved", "rejected", "executing", "done", "failed"]);
export type PlanStatus = z.infer<typeof PlanStatus>;

/** A task with the state of its job (live, FR-KOOR-05). `jobId` is `null` as long as the plan is not running. */
export const PlanTaskView = z.object({
  key: z.string(),
  target: z.string(),
  /** Display name of the team or agent at the time of the proposal. */
  targetName: z.string(),
  instruction: z.string(),
  repositories: z.array(z.string()),
  dependsOn: z.array(z.string()),
  jobId: z.uuid().nullable(),
  jobNumber: z.number().int().min(1).nullable(),
  jobStatus: JobStatus.nullable(),
  /** State of the job's change set (e.g. `conflict`); `null` without a change set. */
  changeSetStatus: ChangeSetStatus.nullable(),
  /** Reason why the job waits in the queue (e.g. "Waiting for #3"). */
  queueReason: z.string().nullable(),
});
export type PlanTaskView = z.infer<typeof PlanTaskView>;

/** A plan with all tasks; `canEdit` and `canApprove` tell the web what the user may do. */
export const Plan = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  coordinatorJobId: z.uuid(),
  coordinatorJobNumber: z.number().int().min(1),
  /** The plan's message in the coordinator's thread. */
  messageId: z.uuid().nullable(),
  status: PlanStatus,
  summary: z.string(),
  requestedByName: z.string().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: IsoTimestamp.nullable(),
  /** Closed by the coordinator (`close_plan`) because the work was done another way or is obsolete. */
  closedAt: IsoTimestamp.nullable(),
  closeReason: z.string().nullable(),
  createdAt: IsoTimestamp,
  tasks: z.array(PlanTaskView),
  /** Numbers of earlier jobs or plans that must be merged before the tasks start; empty = starts right away. */
  startAfter: z.array(z.number().int().min(1)).default([]),
  canEdit: z.boolean(),
  canApprove: z.boolean(),
});
export type Plan = z.infer<typeof Plan>;

/** Editing a plan before approval (FR-KOOR-04): the tasks that should remain, in full. */
export const EditPlanRequest = z
  .object({
    tasks: z.array(PlanTaskInput).min(1, { error: "A plan needs at least one task." }).max(20, { error: "At most 20 tasks allowed." }),
  })
  .superRefine((request, context) => {
    const problem = planGraphProblem(request.tasks);
    if (problem !== undefined) {
      context.addIssue({ code: "custom", message: problem, path: ["tasks"] });
    }
  });
export type EditPlanRequest = z.infer<typeof EditPlanRequest>;

/** Coordinator settings per project (FR-KOOR-01/03): approval requirement and the editable prompt. */
export const CoordinatorSettings = z.object({
  planApprovalRequired: z.boolean(),
  /** How many of the project's jobs may run concurrently per runner. */
  maxParallelJobs: z.number().int().min(1).max(8),
  /** Prompt of the coordinator agent (role); the project's teams are added automatically. */
  prompt: z.string().max(30_000),
  /** Handle of the coordinator, e.g. `koordinator`. */
  handle: z.string().regex(HANDLE_PATTERN),
  /** Capability of the coordinator (determines the CLI and thus the model suggestions). */
  capability: z.string(),
  /** Model of the coordinator; `null` = CLI default. */
  model: z.string().nullable(),
  /** Reasoning effort of the coordinator; `null` = CLI default. */
  effort: AgentEffort.nullable().default(null),
  /** Model provider of the coordinator; `null` = the CLI's own login on the host. */
  providerId: z.uuid().nullable(),
});
export type CoordinatorSettings = z.infer<typeof CoordinatorSettings>;

export const UpdateCoordinatorSettingsRequest = z.object({
  planApprovalRequired: z.boolean(),
  maxParallelJobs: z.number().int({ error: "A whole number is required." }).min(1, { error: "At least 1 job." }).max(8, { error: "At most 8 jobs." }),
  prompt: z.string().trim().max(30_000, { error: "At most 30000 characters allowed." }),
  /** Model of the coordinator; empty or missing = CLI default. */
  model: OptionalAgentModel,
  /** Reasoning effort of the coordinator; empty or missing = CLI default. */
  effort: OptionalAgentEffort,
  /** Model provider of the coordinator; missing or `null` = the CLI's own login on the host. */
  providerId: z.uuid().nullable().default(null),
});
export type UpdateCoordinatorSettingsRequest = z.infer<typeof UpdateCoordinatorSettingsRequest>;

/** Reassigning a waiting job to another team or agent (FR-KOOR-04). */
export const RetargetJobRequest = z.object({
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Invalid handle." }),
});
export type RetargetJobRequest = z.infer<typeof RetargetJobRequest>;
