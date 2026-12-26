import { z } from "zod";
import { MESSAGE_MAX_LENGTH } from "./chat.js";
import { HANDLE_PATTERN, RepositoryAlias } from "./workspaces.js";

// Coordinator tools and `request_job` (FR-KOOR-03, FR-MCP-04). This file depends only on Zod and the
// basic types so that `agent.ts` can include it without creating an import cycle via `host.ts`.

/** Maximum number of tasks in a plan. */
export const PLAN_MAX_TASKS = 20;
/** Maximum number of tasks a job may post via `request_job` (FR-MCP-04). */
export const REQUEST_JOB_MAX_PER_JOB = 10;
/** Maximum depth of a chain of `request_job` tasks: a task of depth 3 may not post another. */
export const REQUEST_JOB_MAX_DEPTH = 3;

/** Maximum number of earlier works a plan may wait for (`startAfter`). */
export const PLAN_MAX_START_AFTER = 5;

/** Maximum length of the title of a task. */
export const TASK_TITLE_MAX_LENGTH = 80;

/**
 * Task text with the title as first line, as it is stored and given to the agent. Without the title if the task
 * already starts with it or would be too long together.
 */
export function instructionWithTitle(task: { readonly title?: string | undefined; readonly instruction: string }): string {
  const title = task.title?.trim() ?? "";
  const combined = `${title}\n\n${task.instruction}`;
  if (title === "" || task.instruction.startsWith(title) || combined.length > MESSAGE_MAX_LENGTH) {
    return task.instruction;
  }
  return combined;
}

/** Key of a task in the plan (e.g. `asset`, `code`): like a handle, unique per plan. */
export const PLAN_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const PlanTaskKey = z.string().regex(PLAN_KEY_PATTERN, {
  error: "A key consists of lowercase letters, digits and hyphens, at most 32 characters.",
});
export type PlanTaskKey = z.infer<typeof PlanTaskKey>;

/** A task as the coordinator proposes it (and as it is edited before approval). */
export const PlanTaskInput = z.object({
  key: PlanTaskKey,
  /** Handle of a team or agent of the project (team: first agent of the team). */
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Invalid handle." }),
  /** Short title for humans (e.g. "Resolve conflict in PR 116"); hello-orca puts it as the first line before the task. */
  title: z.string().trim().max(TASK_TITLE_MAX_LENGTH, { error: `The title has at most ${String(TASK_TITLE_MAX_LENGTH)} characters.` }).optional(),
  instruction: z
    .string()
    .trim()
    .min(1, { error: "The task is empty." })
    .max(MESSAGE_MAX_LENGTH, { error: `At most ${String(MESSAGE_MAX_LENGTH)} characters allowed.` }),
  /** Repositories of the task; empty = the agent's repositories or all of the project's. */
  repositories: z.array(RepositoryAlias).max(50).default([]),
  /** Keys of the tasks that must succeed first (FR-JOB-12). */
  dependsOn: z.array(PlanTaskKey).max(PLAN_MAX_TASKS).default([]),
});
export type PlanTaskInput = z.output<typeof PlanTaskInput>;
export type PlanTaskInputRaw = z.input<typeof PlanTaskInput>;

/** A problem in the structure of a plan; `undefined` if it is fine. Message in English. */
export function planGraphProblem(tasks: readonly Pick<PlanTaskInput, "key" | "dependsOn">[]): string | undefined {
  const keys = new Set<string>();
  for (const task of tasks) {
    if (keys.has(task.key)) {
      return `The key "${task.key}" appears more than once in the plan.`;
    }
    keys.add(task.key);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.key) {
        return `The task "${task.key}" cannot depend on itself.`;
      }
      if (!keys.has(dependency)) {
        return `The task "${task.key}" depends on "${dependency}", which does not exist in the plan.`;
      }
    }
  }
  // Kahn: the tasks on a cycle remain.
  const remaining = new Map(tasks.map((task) => [task.key, new Set(task.dependsOn)]));
  let progress = true;
  while (progress) {
    progress = false;
    for (const [key, dependencies] of remaining) {
      if (dependencies.size === 0) {
        remaining.delete(key);
        for (const other of remaining.values()) {
          other.delete(key);
        }
        progress = true;
      }
    }
  }
  const cyclic = [...remaining.keys()][0];
  return cyclic === undefined ? undefined : `The plan's dependencies have a cycle (affected: "${cyclic}").`;
}

/** A plan with summary and 1..20 tasks; keys unique, dependencies without a cycle (FR-KOOR-03). */
export const ProposePlanInput = z
  .object({
    summary: z
      .string()
      .trim()
      .min(1, { error: "The summary is empty." })
      .max(2000, { error: "At most 2000 characters allowed." }),
    tasks: z
      .array(PlanTaskInput)
      .min(1, { error: "A plan needs at least one task." })
      .max(PLAN_MAX_TASKS, { error: `At most ${String(PLAN_MAX_TASKS)} tasks allowed.` }),
    /**
     * Numbers of earlier jobs or plans (a plan has the number of its coordinator job) that must be merged before any
     * task of this plan starts. The approved plan waits until then.
     */
    startAfter: z
      .array(z.number().int().min(1))
      .max(PLAN_MAX_START_AFTER, { error: `A plan waits for at most ${String(PLAN_MAX_START_AFTER)} earlier works.` })
      .optional(),
  })
  .superRefine((plan, context) => {
    const problem = planGraphProblem(plan.tasks);
    if (problem !== undefined) {
      context.addIssue({ code: "custom", message: problem, path: ["tasks"] });
    }
  });
export type ProposePlanInput = z.output<typeof ProposePlanInput>;

/** Result of `propose_plan`: the stored plan and its state after the proposal. */
export const ProposePlanResult = z.object({
  tool: z.literal("propose_plan"),
  planId: z.uuid(),
  /** `proposed`: waiting for approval; `executing`: started immediately without an approval requirement. */
  status: z.enum(["proposed", "executing"]),
});
export type ProposePlanResult = z.infer<typeof ProposePlanResult>;

/** Input of `request_job` (FR-MCP-04): a task for another team or agent. */
export const RequestJobInput = z.object({
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Invalid handle." }),
  /** Short title for humans (e.g. "Resolve conflict in PR 116"); hello-orca puts it as the first line before the task. */
  title: z.string().trim().max(TASK_TITLE_MAX_LENGTH, { error: `The title has at most ${String(TASK_TITLE_MAX_LENGTH)} characters.` }).optional(),
  instruction: z
    .string()
    .trim()
    .min(1, { error: "The task is empty." })
    .max(MESSAGE_MAX_LENGTH, { error: `At most ${String(MESSAGE_MAX_LENGTH)} characters allowed.` }),
  repositories: z.array(RepositoryAlias).max(50).optional(),
  /** The new task only starts once the requesting job has succeeded. */
  dependsOnCurrent: z.boolean().default(false),
});
export type RequestJobInput = z.output<typeof RequestJobInput>;

/** Result of `request_job`: the new job. */
export const RequestJobResult = z.object({
  tool: z.literal("request_job"),
  jobId: z.uuid(),
  jobNumber: z.number().int().min(1),
});
export type RequestJobResult = z.infer<typeof RequestJobResult>;

/** Input of `report_blocked`: an agent ends its job without success because it cannot do the task. */
export const ReportBlockedInput = z.object({
  /** One or two sentences for humans: what is missing. */
  reason: z.string().trim().min(1, { error: "The reason is empty." }).max(500, { error: "At most 500 characters allowed." }),
});
export type ReportBlockedInput = z.output<typeof ReportBlockedInput>;

/** Result of `report_blocked`: the job will end as failed; jobs waiting for it do not start. */
export const ReportBlockedResult = z.object({ tool: z.literal("report_blocked") });
export type ReportBlockedResult = z.infer<typeof ReportBlockedResult>;

/**
 * Maximum number of automatic repair attempts per failed task: this is how often the coordinator, after a
 * failure, starts a failure analysis on its own or a new attempt via `retry_job`. After that it asks a human.
 */
export const RECOVERY_MAX_ATTEMPTS = 2;

/** Input of `retry_job`: the coordinator restarts a failed job, optionally with an adjusted task. */
export const RetryJobInput = z.object({
  /** Number of the failed or cancelled job (without #). */
  job: z.number().int().min(1),
  /** New task; without it the original applies. It replaces the old task entirely. */
  instruction: z
    .string()
    .trim()
    .min(1, { error: "The task is empty." })
    .max(MESSAGE_MAX_LENGTH, { error: `At most ${String(MESSAGE_MAX_LENGTH)} characters allowed.` })
    .optional(),
  /** Different target (handle of a team or agent); without it the same agent. */
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Invalid handle." }).optional(),
});
export type RetryJobInput = z.output<typeof RetryJobInput>;

/** Result of `retry_job`: the new attempt. */
export const RetryJobResult = z.object({
  tool: z.literal("retry_job"),
  jobId: z.uuid(),
  jobNumber: z.number().int().min(1),
});
export type RetryJobResult = z.infer<typeof RetryJobResult>;

/**
 * Input of `release_job`: a waiting job hangs on a failed predecessor whose work another
 * job has meanwhile done (or which is no longer needed). The coordinator removes the dependency and optionally switches it
 * to the other job; the waiting job is then scheduled again and builds on that job's branch.
 */
export const ReleaseJobInput = z.object({
  /** Number of the waiting job (without #). */
  job: z.number().int().min(1),
  /** Number of the predecessor it should no longer wait for; without it all failed and cancelled ones. */
  from: z.number().int().min(1).optional(),
  /** Number of the job that did or does the work instead; the waiting job builds on it. */
  replaceWith: z.number().int().min(1).optional(),
});
export type ReleaseJobInput = z.output<typeof ReleaseJobInput>;

/** Result of `release_job`: the predecessors the job is still waiting for. */
export const ReleaseJobResult = z.object({
  tool: z.literal("release_job"),
  jobNumber: z.number().int().min(1),
  waitingFor: z.array(z.number().int().min(1)),
});
export type ReleaseJobResult = z.infer<typeof ReleaseJobResult>;

/** Reason when closing: one sentence for humans, e.g. "Replaced by #27 (PR #112 merged)." */
const CloseReason = z.string().trim().min(1, { error: "The reason is empty." }).max(500, { error: "At most 500 characters allowed." });

/**
 * Input of `close_job`: the coordinator closes a job whose work is done, replaced or no longer needed,
 * without restarting it. A running or waiting job is cancelled; a failed, cancelled
 * or successful job with an open change set (e.g. conflict) counts as done afterwards. Whoever waits for it keeps
 * waiting: use `release_job` or likewise `close_job` for that.
 */
export const CloseJobInput = z.object({
  /** Number of the job (without #). */
  job: z.number().int().min(1),
  reason: CloseReason,
});
export type CloseJobInput = z.output<typeof CloseJobInput>;

/** Result of `close_job`. */
export const CloseJobResult = z.object({
  tool: z.literal("close_job"),
  jobNumber: z.number().int().min(1),
  /** The job was still running or waiting and was cancelled for that. */
  cancelled: z.boolean(),
  /** Waiting jobs that wait for this job and are therefore still blocked. */
  blockedJobs: z.array(z.number().int().min(1)),
});
export type CloseJobResult = z.infer<typeof CloseJobResult>;

/**
 * Input of `close_plan`: the coordinator closes a plan whose work was done another way or is obsolete
 * (e.g. a plan on "failed" although all parts were done differently). Tasks that are still running or
 * waiting are cancelled; failed tasks count as done. A plan not yet approved counts
 * as rejected.
 */
export const ClosePlanInput = z.object({
  /** Number of the coordinator job that proposed the plan (without #), as in the project status. */
  plan: z.number().int().min(1),
  reason: CloseReason,
});
export type ClosePlanInput = z.output<typeof ClosePlanInput>;

/**
 * Input of `continue_work`: a coordinator run started from the main chat continues an earlier work instead of
 * opening a new one (the message refers to it, e.g. a follow-up wish right after it). The human's message and the
 * run move into that work's thread; the run then works on there as a step of that work.
 */
export const ContinueWorkInput = z.object({
  /** Number of a job of the earlier work (the work itself or one of its steps), without #, as in the project status. */
  work: z.number().int().min(1),
  /** One sentence why the message belongs to that work. */
  reason: z.string().trim().min(1).max(500),
});
export type ContinueWorkInput = z.output<typeof ContinueWorkInput>;

/** Maximum number of thread messages `continue_work` returns as context. */
export const CONTINUE_WORK_CONTEXT_MESSAGES = 20;

/** Result of `continue_work`: the work now continued and the latest messages of its thread as context. */
export const ContinueWorkResult = z.object({
  tool: z.literal("continue_work"),
  workJobNumber: z.number().int().min(1),
  /** Latest messages of the work's thread, oldest first, one per line ("Author: text"). */
  context: z.array(z.string().max(2000)).max(CONTINUE_WORK_CONTEXT_MESSAGES),
});
export type ContinueWorkResult = z.infer<typeof ContinueWorkResult>;

/** Result of `close_plan`: the task jobs that were closed in the process. */
export const ClosePlanResult = z.object({
  tool: z.literal("close_plan"),
  plan: z.number().int().min(1),
  closedJobs: z.array(z.number().int().min(1)),
});
export type ClosePlanResult = z.infer<typeof ClosePlanResult>;

/**
 * Input of `merge_change_set`: the coordinator approves a job's open change set and has it merged. Only
 * allowed if the project settings cover it ("Auto-merge" on) or a human who may approve triggered the
 * coordinator run. The server rejects conflicts, red checks and running merges.
 */
export const MergeChangeSetInput = z.object({
  /** Number of the job whose change set is merged (without #). */
  job: z.number().int().min(1),
  /** One sentence for humans on why it is merged (appears in the job's thread). */
  reason: z.string().trim().min(1, { error: "The reason is empty." }).max(500, { error: "At most 500 characters allowed." }),
  /**
   * The human's message in the work's thread that already approved the result in words ("Gut", "passt", "merge").
   * hello-orca checks that it is a human's message in that thread, written after the job started, by someone who may
   * approve; the approval then counts as theirs.
   */
  approvalMessageId: z.uuid().optional(),
});
export type MergeChangeSetInput = z.output<typeof MergeChangeSetInput>;

/** Result of `merge_change_set`: the merge has started; hello-orca reports the result in the job's thread. */
export const MergeChangeSetResult = z.object({
  tool: z.literal("merge_change_set"),
  jobNumber: z.number().int().min(1),
});
export type MergeChangeSetResult = z.infer<typeof MergeChangeSetResult>;
