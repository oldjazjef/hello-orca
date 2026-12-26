import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { toIso } from "../common/time.js";
import {
  type AgentOutcome,
  type CoordinatorSettings,
  type EditPlanRequest,
  type Plan,
  type PlanTaskInput,
  type PlanTaskView,
  instructionWithTitle,
  planBranchName,
  type ProposePlanInput,
  type ProposePlanResult,
  type UpdateCoordinatorSettingsRequest,
} from "@orca/protocol";
import { and, asc, eq } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { ChatService } from "../chat/chat.service.js";
import { planMessageIds } from "./plan-progress.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { ModelProvidersService } from "../providers/model-providers.service.js";
import {
  type ChatMessageRow,
  changeSets,
  chatMessages,
  type JobRow,
  jobs,
  planTasks,
  type PlanRow,
  plans,
  type ProjectAgentRow,
  projectAgents,
  projectRepositories,
  projects,
  projectTeams,
  users,
} from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { coordinatorAgentOf, coordinatorTeamPrompt, effectiveCoordinatorPrompt, mayChangePlan, type ResolvedTarget, resolveTarget, teamOverviews } from "./coordinator.js";
import { waitsForSlot } from "../jobs/job-scheduler.js";

/** An action from a tool or endpoint: result for the agent plus what is to be reported after the commit. */
export interface ActionEffects {
  readonly outcome: AgentOutcome;
  readonly projectId: string;
  /** New or changed messages (thread roots, status notes, plan messages). */
  readonly notes: readonly ChatMessageRow[];
  /** Messages that changed (e.g. the plan in the thread). */
  readonly updatedMessageIds: readonly string[];
  /** Jobs that were newly created or changed. */
  readonly jobIds: readonly string[];
  /** Jobs that the coordinator cancelled in the process (`close_job`, `close_plan`); host and plan learn of it afterwards. */
  readonly cancelledJobIds?: readonly string[];
}

/** A job that proposes a plan or calls a tool; only the fields the action needs. */
export interface PlanningJob {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  readonly agentId: string | null;
  readonly agentHandle: string;
  readonly threadRootMessageId: string;
  /** Chat the run comes from (`null` = main chat); plan notices land there. */
  readonly chatId: string | null;
  readonly createdByUserId: string | null;
  readonly coordinator: boolean;
}

/** Who approved a plan; without a value it ran without an approval requirement. */
interface Approval {
  readonly userId: string;
  readonly name: string;
}

/** State of a target before it is needed for a job. */
interface CheckedTasks {
  readonly targets: ReadonlyMap<string, ResolvedTarget>;
  readonly aliasesByKey: ReadonlyMap<string, readonly string[]>;
}

/** An error text for the agent or the endpoint if the subtasks do not fit. */
type TaskCheck = { readonly ok: true; readonly checked: CheckedTasks } | { readonly ok: false; readonly error: string };

/**
 * Coordinator plans (FR-KOOR-03/04/05): proposal via `propose_plan`, approval, editing before approval, rejection,
 * creation of the jobs with dependencies after approval and the project's settings. Progress runs via
 * `PlanProgressService`.
 */
@Injectable()
export class PlansService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
      private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
    private readonly audit: AuditService,
    private readonly providers: ModelProvidersService,
  ) {}

  /**
   * The coordinator job for a mention of `@koordinator` (FR-KOOR-02). Runs in the message's transaction context. The
   * prompt contains the project's teams and agents; the task is the message.
   */
  async createCoordinatorJob(tx: Transaction, input: { readonly projectId: string; readonly message: ChatMessageRow; readonly createdByUserId: string; readonly instruction?: string | undefined }): Promise<JobRow> {
    const agent = await coordinatorAgentOf(tx, input.projectId);
    if (agent === undefined) {
      throw new ConflictException("The project has no coordinator.");
    }
    const [team] = await tx.select().from(projectTeams).where(eq(projectTeams.id, agent.teamId)).limit(1);
    if (team === undefined) {
      throw new ConflictException("The coordinator's team is missing.");
    }
    const repositories = await this.repositoryAliases(tx, input.projectId);
    const teams = await teamOverviews(tx, input.projectId);
    const [project] = await tx.select({ maxParallelJobs: projects.maxParallelJobs }).from(projects).where(eq(projects.id, input.projectId)).limit(1);
    return this.jobs.insertJob(tx, {
      projectId: input.projectId,
      agent: { ...agent, rolePrompt: effectiveCoordinatorPrompt(agent.rolePrompt) },
      team,
      instruction: input.instruction ?? input.message.body,
      repositoryAliases: repositories,
      createdByUserId: input.createdByUserId,
      threadRoot: input.message,
      teamPrompt: coordinatorTeamPrompt(teams, repositories, project?.maxParallelJobs ?? 1),
      coordinator: true,
    });
  }

  /**
   * `propose_plan` (FR-KOOR-03): stores the plan and its subtasks, shows it in the coordinator's thread and
   * mentions it briefly in the main channel. Without an approval requirement in the project it starts immediately.
   */
  async propose(tx: Transaction, job: PlanningJob, input: ProposePlanInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Only the coordinator can propose a plan.") };
    }
    const [existing] = await tx.select({ id: plans.id }).from(plans).where(eq(plans.coordinatorJobId, job.id)).limit(1);
    if (existing !== undefined) {
      return { ...base, outcome: failure("There is already a plan for this coordinator run. A second plan is not intended.") };
    }
    const checked = await this.checkTasks(tx, job.projectId, input.tasks);
    if (!checked.ok) {
      return { ...base, outcome: failure(checked.error) };
    }
    const unknownWork = await this.unknownWork(tx, job, input.startAfter ?? []);
    if (unknownWork !== undefined) {
      return { ...base, outcome: failure(unknownWork) };
    }
    const [project] = await tx.select({ required: projects.planApprovalRequired }).from(projects).where(eq(projects.id, job.projectId)).limit(1);
    const approvalRequired = project?.required ?? true;
    const [plan] = await tx
      .insert(plans)
      .values({ projectId: job.projectId, coordinatorJobId: job.id, status: "proposed", summary: input.summary, startAfter: [...new Set(input.startAfter ?? [])] })
      .returning();
    if (plan === undefined) {
      throw new Error("Plan not created.");
    }
    await tx.insert(planTasks).values(
      input.tasks.map((task, position) => ({
        planId: plan.id,
        key: task.key,
        target: task.target,
        instruction: instructionWithTitle(task),
        repositoryAliases: [...task.repositories],
        dependsOn: [...task.dependsOn],
        position,
      })),
    );
    const message = await this.chat.insert(tx, {
      projectId: job.projectId,
      threadId: job.threadRootMessageId,
      kind: "agent",
      authorAgentId: job.agentId ?? undefined,
      body: renderPlanBody(input),
      jobId: job.id,
    });
    // The plan card is in the coordinator's thread; in the main channel the work's card shows it (`Job.plan`), so there is
    // no separate pointer message any more.
    await tx.update(plans).set({ messageId: message.id }).where(eq(plans.id, plan.id));
    const notes: ChatMessageRow[] = [message];
    const jobIds: string[] = [];
    let status: ProposePlanResult["status"] = "proposed";
    if (!approvalRequired) {
      const started = await this.start(tx, plan, job.createdByUserId, undefined);
      notes.push(...started.notes);
      jobIds.push(...started.jobIds);
      status = "executing";
    }
    const result: ProposePlanResult = { tool: "propose_plan", planId: plan.id, status };
    return { projectId: job.projectId, outcome: { ok: true, result }, notes, updatedMessageIds: [], jobIds };
  }

  /** Error for a `startAfter` number that is not an earlier job of the project. */
  private async unknownWork(tx: Transaction, job: PlanningJob, numbers: readonly number[]): Promise<string | undefined> {
    for (const number of numbers) {
      if (number === job.number) {
        return "A plan cannot wait for itself (startAfter).";
      }
      const [known] = await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.projectId, job.projectId), eq(jobs.number, number))).limit(1);
      if (known === undefined) {
        return `There is no job or plan #${String(number)} in this project (startAfter).`;
      }
    }
    return undefined;
  }

  /** A view of the plan for a user (buttons depending on rights). */
  async get(membership: WorkspaceMembership, projectId: string, planId: string): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const plan = await this.findPlan(projectId, planId);
    return this.view(plan, membership);
  }

  /** Approval by a human (FR-KOOR-03): creates the jobs with their dependencies. Only while the plan is waiting. */
  async approve(membership: WorkspaceMembership, projectId: string, planId: string): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const effects = await this.db.transaction(async (tx) => {
      const plan = await this.lockPlan(tx, projectId, planId);
      if (plan.status !== "proposed") {
        throw new ConflictException("The plan is no longer waiting for approval.");
      }
      const coordinator = await this.coordinatorJobOf(tx, plan);
      const tasks = await this.loadTasks(tx, plan.id);
      const checked = await this.checkTasks(tx, projectId, tasks.map(toInput));
      if (!checked.ok) {
        throw new ConflictException(checked.error);
      }
      const approver = await this.nameOf(tx, membership.userId);
      const started = await this.start(tx, plan, coordinator.createdByUserId, { userId: membership.userId, name: approver ?? "a member" });
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "plan.approved",
        target: { planId, projectId, number: 0 },
      });
      return started;
    });
    await this.announce(effects);
    return this.get(membership, projectId, planId);
  }

  /** Rejection: the plan is not executed; the thread gets a note. */
  async reject(membership: WorkspaceMembership, projectId: string, planId: string): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const note = await this.db.transaction(async (tx) => {
      const plan = await this.lockPlan(tx, projectId, planId);
      if (plan.status !== "proposed") {
        throw new ConflictException("The plan is no longer waiting for approval.");
      }
      await tx.update(plans).set({ status: "rejected" }).where(eq(plans.id, plan.id));
      const [job] = await tx.select({ threadRootMessageId: jobs.threadRootMessageId, number: jobs.number }).from(jobs).where(eq(jobs.id, plan.coordinatorJobId)).limit(1);
      const rejecter = await this.nameOf(tx, membership.userId);
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "plan.rejected",
        target: { planId, projectId, number: job?.number ?? 0 },
      });
      return { messageIds: planMessageIds(plan), coordinatorJobId: plan.coordinatorJobId, job, text: `Plan rejected by ${rejecter ?? "a member"}.` };
    });
    if (note.job !== undefined) {
      const posted = await this.chat.insert(this.db, {
        projectId,
        threadId: note.job.threadRootMessageId,
        kind: "system",
        body: note.text,
      });
      await this.chat.announce([posted]);
    }
    await this.chat.announceUpdated(note.messageIds.map((id) => ({ id, projectId })));
    // The proposing job carries the plan's status ("waits on you"): clients need its new version too.
    await this.jobs.announce(projectId, note.coordinatorJobId);
    return this.get(membership, projectId, planId);
  }

  /**
   * Editing before approval (FR-KOOR-04): the subtasks are replaced by the passed list (remove,
   * change target or task). Owners, admins and the requester of the coordinator run are authorized.
   */
  async edit(membership: WorkspaceMembership, projectId: string, planId: string, request: EditPlanRequest): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const messageIds = await this.db.transaction(async (tx) => {
      const plan = await this.lockPlan(tx, projectId, planId);
      const coordinator = await this.coordinatorJobOf(tx, plan);
      if (!mayChangePlan(membership, coordinator.createdByUserId)) {
        throw new ConflictException("Only owners, admins or the requester of the coordinator run can change the plan.");
      }
      if (plan.status !== "proposed") {
        throw new ConflictException("The plan can no longer be changed after approval.");
      }
      const checked = await this.checkTasks(tx, projectId, request.tasks);
      if (!checked.ok) {
        throw new BadRequestException(checked.error);
      }
      await tx.delete(planTasks).where(eq(planTasks.planId, plan.id));
      await tx.insert(planTasks).values(
        request.tasks.map((task, position) => ({
          planId: plan.id,
          key: task.key,
          target: task.target,
          instruction: instructionWithTitle(task),
          repositoryAliases: [...task.repositories],
          dependsOn: [...task.dependsOn],
          position,
        })),
      );
      if (plan.messageId !== null) {
        await tx.update(chatMessages).set({ body: renderPlanBody({ summary: plan.summary, tasks: request.tasks, startAfter: plan.startAfter }) }).where(eq(chatMessages.id, plan.messageId));
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "plan.edited",
        target: { planId, projectId, number: coordinator.number },
      });
      return planMessageIds(plan);
    });
    await this.chat.announceUpdated(messageIds.map((id) => ({ id, projectId })));
    return this.get(membership, projectId, planId);
  }

  /** Settings of the coordinator: approval requirement and prompt (FR-KOOR-01/03). */
  async settings(workspaceId: string, projectId: string): Promise<CoordinatorSettings> {
    const [project] = await this.db.select({ id: projects.id, required: projects.planApprovalRequired, maxParallelJobs: projects.maxParallelJobs }).from(projects).where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).limit(1);
    if (project === undefined) {
      throw new NotFoundException("Project not found.");
    }
    const agent = await coordinatorAgentOf(this.db, projectId);
    if (agent === undefined) {
      throw new ConflictException("The project has no coordinator.");
    }
    return { planApprovalRequired: project.required, maxParallelJobs: project.maxParallelJobs, prompt: effectiveCoordinatorPrompt(agent.rolePrompt), handle: agent.handle, capability: agent.capability, model: agent.model, effort: agent.effort, providerId: agent.providerId };
  }

  /** Stores the settings (owners and admins only, checked in the controller). */
  async updateSettings(membership: WorkspaceMembership, projectId: string, request: UpdateCoordinatorSettingsRequest): Promise<CoordinatorSettings> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.db.transaction(async (tx) => {
      await tx.update(projects).set({ planApprovalRequired: request.planApprovalRequired, maxParallelJobs: request.maxParallelJobs }).where(eq(projects.id, projectId));
      const agent = await coordinatorAgentOf(tx, projectId);
      if (agent === undefined) {
        throw new ConflictException("The project has no coordinator.");
      }
      await this.providers.assertAgentProviders(tx, membership.workspaceId, [{ capability: agent.capability, providerId: request.providerId }]);
      await tx.update(projectAgents).set({ rolePrompt: request.prompt, model: request.model, effort: request.effort, providerId: request.providerId }).where(eq(projectAgents.id, agent.id));
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "coordinator.settings_changed",
        target: { projectId, number: 0 },
      });
    });
    return this.settings(membership.workspaceId, projectId);
  }

  /** Reports the results of an action after the commit: messages, changed messages, jobs and the scheduling. */
  async announce(effects: ActionEffects): Promise<void> {
    await this.chat.announce(effects.notes);
    await this.chat.announceUpdated(effects.updatedMessageIds.map((id) => ({ id, projectId: effects.projectId })));
    for (const jobId of effects.jobIds) {
      await this.jobs.announce(effects.projectId, jobId);
    }
    if (effects.jobIds.length > 0) {
      await this.scheduler.schedule(effects.projectId);
    }
  }

  /**
   * Starts a plan: creates a job per subtask, in dependency order, with a root message in the main channel
   * "Plan step <key>: …". The jobs belong to the human who triggered the coordinator (FR-KOOR-03).
   */
  private async start(tx: Transaction, plan: PlanRow, requesterUserId: string | null, approval: Approval | undefined): Promise<ActionEffects> {
    const coordinator = await this.coordinatorJobOf(tx, plan);
    const tasks = await this.loadTasks(tx, plan.id);
    const checked = await this.checkTasks(tx, plan.projectId, tasks.map(toInput));
    if (!checked.ok) {
      throw new ConflictException(checked.error);
    }
    const order = topologicalKeys(tasks);
    const jobIdByKey = new Map<string, string>();
    const notes: ChatMessageRow[] = [];
    const jobIds: string[] = [];
    for (const key of order) {
      const task = tasks.find((candidate) => candidate.key === key);
      const target = checked.checked.targets.get(key);
      const aliases = checked.checked.aliasesByKey.get(key) ?? [];
      if (task === undefined || target === undefined) {
        throw new ConflictException("Subtask cannot be resolved.");
      }
      // Plan steps are sub-tasks of the coordinator's work and run in its thread.
      const root = await this.chat.insert(tx, {
        projectId: plan.projectId,
        threadId: coordinator.threadRootMessageId,
        kind: "agent",
        authorAgentId: coordinator.agentId ?? undefined,
        body: `Plan step ${key} (plan of #${String(coordinator.number)}): ${task.instruction}`,
      });
      notes.push(root);
      const dependsOn = task.dependsOn.map((dependency) => jobIdByKey.get(dependency)).filter((id): id is string => id !== undefined);
      const job = await this.jobs.insertJob(tx, {
        projectId: plan.projectId,
        agent: target.agent,
        team: target.team,
        instruction: task.instruction,
        repositoryAliases: aliases,
        createdByUserId: requesterUserId,
        threadRoot: root,
        dependsOn,
        // All tasks of a plan publish to one branch: one pull request per plan.
        branch: planBranchName(coordinator.number),
        // Loop protection: the plan's steps belong to the chain of the coordinator run that proposed it.
        chainFromJobId: coordinator.id,
      });
      jobIdByKey.set(key, job.id);
      jobIds.push(job.id);
      await tx.update(planTasks).set({ jobId: job.id }).where(eq(planTasks.id, task.id));
    }
    await tx
      .update(plans)
      .set({ status: "executing", approvedAt: new Date(), approvedBy: approval?.userId ?? null })
      .where(eq(plans.id, plan.id));
    const text =
      approval === undefined
        ? `Plan started without approval: ${String(jobIds.length)} tasks created.`
        : `Plan approved by ${approval.name}: ${String(jobIds.length)} tasks created.`;
    notes.push(await this.chat.insert(tx, { projectId: plan.projectId, threadId: coordinator.threadRootMessageId, kind: "job_status", body: text, jobId: coordinator.id }));
    const updated = planMessageIds(plan);
    // The proposing job is announced too: it carries the plan's status ("waits on you").
    return { outcome: { ok: true, result: { tool: "propose_plan", planId: plan.id, status: "executing" } }, projectId: plan.projectId, notes, updatedMessageIds: updated, jobIds: [...jobIds, coordinator.id] };
  }

  /** Checks targets and repositories of all subtasks; the message is meant for Claude or the endpoint. */
  private async checkTasks(executor: Database | Transaction, projectId: string, tasks: readonly PlanTaskInput[]): Promise<TaskCheck> {
    const repositories = new Set(await this.repositoryAliases(executor, projectId));
    const targets = new Map<string, ResolvedTarget>();
    const aliasesByKey = new Map<string, readonly string[]>();
    for (const task of tasks) {
      const target = await resolveTarget(executor, projectId, task.target);
      if (target === undefined) {
        return { ok: false, error: `Unknown target @${task.target} (subtask "${task.key}"). Only teams and agents of the project are possible.` };
      }
      const unknown = task.repositories.find((alias) => !repositories.has(alias));
      if (unknown !== undefined) {
        return { ok: false, error: `Unknown repository "${unknown}" (subtask "${task.key}").` };
      }
      targets.set(task.key, target);
      aliasesByKey.set(task.key, task.repositories.length > 0 ? task.repositories : await this.agentAliases(executor, projectId, target.agent));
    }
    return { ok: true, checked: { targets, aliasesByKey } };
  }

  private async agentAliases(executor: Database | Transaction, projectId: string, agent: ProjectAgentRow): Promise<string[]> {
    if (agent.repositoryAliases.length > 0) {
      return agent.repositoryAliases;
    }
    return this.repositoryAliases(executor, projectId);
  }

  private async repositoryAliases(executor: Database | Transaction, projectId: string): Promise<string[]> {
    const rows = await executor.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, projectId));
    return rows.map((row) => row.alias);
  }

  private async findPlan(projectId: string, planId: string): Promise<PlanRow> {
    const [plan] = await this.db.select().from(plans).where(and(eq(plans.id, planId), eq(plans.projectId, projectId))).limit(1);
    if (plan === undefined) {
      throw new NotFoundException("Plan not found.");
    }
    return plan;
  }

  private async lockPlan(tx: Transaction, projectId: string, planId: string): Promise<PlanRow> {
    const [plan] = await tx.select().from(plans).where(and(eq(plans.id, planId), eq(plans.projectId, projectId))).limit(1).for("update");
    if (plan === undefined) {
      throw new NotFoundException("Plan not found.");
    }
    return plan;
  }

  private async loadTasks(executor: Database | Transaction, planId: string) {
    return executor.select().from(planTasks).where(eq(planTasks.planId, planId)).orderBy(asc(planTasks.position));
  }

  private async coordinatorJobOf(executor: Database | Transaction, plan: PlanRow): Promise<{ readonly id: string; readonly number: number; readonly agentId: string | null; readonly threadRootMessageId: string; readonly chatId: string | null; readonly createdByUserId: string | null }> {
    const [job] = await executor
      .select({ id: jobs.id, number: jobs.number, agentId: jobs.agentId, threadRootMessageId: jobs.threadRootMessageId, chatId: jobs.chatId, createdByUserId: jobs.createdByUserId })
      .from(jobs)
      .where(eq(jobs.id, plan.coordinatorJobId))
      .limit(1);
    if (job === undefined) {
      throw new NotFoundException("Coordinator run not found.");
    }
    return job;
  }

  private async nameOf(executor: Database | Transaction, userId: string): Promise<string | undefined> {
    const [row] = await executor.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    return row?.name;
  }

  /** The view of a plan with the state of each subtask. */
  private async view(plan: PlanRow, membership: WorkspaceMembership | undefined): Promise<Plan> {
    const coordinator = await this.coordinatorJobOf(this.db, plan);
    const taskRows = await this.db
      .select({ task: planTasks, job: jobs, changeSetStatus: changeSets.status })
      .from(planTasks)
      .leftJoin(jobs, eq(jobs.id, planTasks.jobId))
      .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
      .where(eq(planTasks.planId, plan.id))
      .orderBy(asc(planTasks.position));
    const tasks: PlanTaskView[] = [];
    for (const row of taskRows) {
      const resolved = await resolveTarget(this.db, plan.projectId, row.task.target);
      const targetName = resolved === undefined ? row.task.target : resolved.agent.handle === row.task.target ? resolved.agent.name : resolved.team.name;
      tasks.push({
        key: row.task.key,
        target: row.task.target,
        targetName,
        instruction: row.task.instruction,
        repositories: row.task.repositoryAliases,
        dependsOn: row.task.dependsOn,
        jobId: row.job?.id ?? null,
        jobNumber: row.job?.number ?? null,
        jobStatus: row.job === null ? null : waitsForSlot(row.job) ? "queued" : row.job.status,
        changeSetStatus: row.changeSetStatus,
        queueReason: row.job?.queueReason ?? null,
      });
    }
    const requestedByName = coordinator.createdByUserId === null ? null : (await this.nameOf(this.db, coordinator.createdByUserId)) ?? null;
    const approvedByName = plan.approvedBy === null ? null : (await this.nameOf(this.db, plan.approvedBy)) ?? null;
    const open = plan.status === "proposed";
    return {
      id: plan.id,
      projectId: plan.projectId,
      coordinatorJobId: plan.coordinatorJobId,
      coordinatorJobNumber: coordinator.number,
      messageId: plan.messageId,
      status: plan.status,
      summary: plan.summary,
      requestedByName,
      approvedByName,
      approvedAt: plan.approvedAt === null ? null : toIso(plan.approvedAt),
      closedAt: plan.closedAt === null ? null : toIso(plan.closedAt),
      closeReason: plan.closeReason,
      createdAt: toIso(plan.createdAt),
      tasks,
      startAfter: plan.startAfter,
      canEdit: membership !== undefined && open && mayChangePlan(membership, coordinator.createdByUserId),
      canApprove: membership !== undefined && open,
    };
  }
}

/** The proposal as a subtask input (for the check when approving). */
function toInput(row: { key: string; target: string; instruction: string; repositoryAliases: string[]; dependsOn: string[] }): PlanTaskInput {
  return { key: row.key, target: row.target, instruction: row.instruction, repositories: row.repositoryAliases, dependsOn: row.dependsOn };
}

/** Order of the subtasks: predecessors first (the order is acyclic, checked at proposal). */
function topologicalKeys(tasks: readonly { key: string; dependsOn: string[] }[]): string[] {
  const done = new Set<string>();
  const order: string[] = [];
  let progress = true;
  while (order.length < tasks.length && progress) {
    progress = false;
    for (const task of tasks) {
      if (!done.has(task.key) && task.dependsOn.every((dependency) => done.has(dependency))) {
        done.add(task.key);
        order.push(task.key);
        progress = true;
      }
    }
  }
  return order;
}

/** The text of the plan in the thread: summary and per subtask target, task, repository and predecessors. */
export function renderPlanBody(plan: { readonly summary: string; readonly tasks: readonly PlanTaskInput[]; readonly startAfter?: readonly number[] | undefined }): string {
  const lines = [`Plan: ${plan.summary}`, ""];
  if (plan.startAfter !== undefined && plan.startAfter.length > 0) {
    lines.push(`Starts only after ${plan.startAfter.map((number) => `#${String(number)}`).join(", ")} is merged.`, "");
  }
  for (const task of plan.tasks) {
    const repos = task.repositories.length === 0 ? "" : ` [Repositories: ${task.repositories.join(", ")}]`;
    const after = task.dependsOn.length === 0 ? "" : ` (after: ${task.dependsOn.join(", ")})`;
    lines.push(`- ${task.key} → @${task.target}: ${task.instruction}${repos}${after}`);
  }
  return lines.join("\n");
}

function failure(error: string): AgentOutcome {
  return { ok: false, error };
}

