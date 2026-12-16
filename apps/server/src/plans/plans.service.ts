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

/** Eine Aktion aus einem Werkzeug oder Endpunkt: Ergebnis für den Agent plus, was nach dem Commit zu melden ist. */
export interface ActionEffects {
  readonly outcome: AgentOutcome;
  readonly projectId: string;
  /** Neue oder geänderte Nachrichten (Thread-Wurzeln, Statusnotizen, Plan-Nachrichten). */
  readonly notes: readonly ChatMessageRow[];
  /** Nachrichten, die sich geändert haben (z. B. der Plan im Thread). */
  readonly updatedMessageIds: readonly string[];
  /** Jobs, die neu angelegt oder geändert wurden. */
  readonly jobIds: readonly string[];
  /** Jobs, die der Koordinator dabei abgebrochen hat (`close_job`, `close_plan`); Host und Plan erfahren es danach. */
  readonly cancelledJobIds?: readonly string[];
}

/** Ein Job, der einen Plan vorschlägt oder ein Werkzeug aufruft; nur die Felder, die die Aktion braucht. */
export interface PlanningJob {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  readonly agentId: string | null;
  readonly agentHandle: string;
  readonly threadRootMessageId: string;
  /** Chat, aus dem der Lauf kommt (`null` = Hauptchat); Plan-Hinweise landen dort. */
  readonly chatId: string | null;
  readonly createdByUserId: string | null;
  readonly coordinator: boolean;
}

/** Wer einen Plan freigegeben hat; ohne Angabe lief er ohne Freigabepflicht. */
interface Approval {
  readonly userId: string;
  readonly name: string;
}

/** Stand eines Ziels, bevor es für einen Job gebraucht wird. */
interface CheckedTasks {
  readonly targets: ReadonlyMap<string, ResolvedTarget>;
  readonly aliasesByKey: ReadonlyMap<string, readonly string[]>;
}

/** Ein Fehlertext für den Agent oder den Endpunkt, wenn die Teilaufgaben nicht passen. */
type TaskCheck = { readonly ok: true; readonly checked: CheckedTasks } | { readonly ok: false; readonly error: string };

/**
 * Koordinator-Pläne (FR-KOOR-03/04/05): Vorschlag über `propose_plan`, Freigabe, Bearbeitung vor der Freigabe, Ablehnung,
 * Anlage der Jobs mit Abhängigkeiten nach der Freigabe und die Einstellungen des Projekts. Der Fortschritt läuft über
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
  ) {}

  /**
   * Der Koordinator-Job zu einer Erwähnung von `@koordinator` (FR-KOOR-02). Läuft im Transaktionskontext der Nachricht. Der
   * Prompt enthält die Teams und Agents des Projekts; der Auftrag ist die Nachricht.
   */
  async createCoordinatorJob(tx: Transaction, input: { readonly projectId: string; readonly message: ChatMessageRow; readonly createdByUserId: string; readonly instruction?: string | undefined }): Promise<JobRow> {
    const agent = await coordinatorAgentOf(tx, input.projectId);
    if (agent === undefined) {
      throw new ConflictException("Das Projekt hat keinen Koordinator.");
    }
    const [team] = await tx.select().from(projectTeams).where(eq(projectTeams.id, agent.teamId)).limit(1);
    if (team === undefined) {
      throw new ConflictException("Das Team des Koordinators fehlt.");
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
   * `propose_plan` (FR-KOOR-03): speichert den Plan und seine Teilaufgaben, zeigt ihn im Thread des Koordinators und
   * nennt ihn kurz im Hauptkanal. Ohne Freigabepflicht im Projekt startet er sofort.
   */
  async propose(tx: Transaction, job: PlanningJob, input: ProposePlanInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Nur der Koordinator kann einen Plan vorschlagen.") };
    }
    const [existing] = await tx.select({ id: plans.id }).from(plans).where(eq(plans.coordinatorJobId, job.id)).limit(1);
    if (existing !== undefined) {
      return { ...base, outcome: failure("Für diesen Koordinator-Lauf gibt es schon einen Plan. Ein zweiter Plan ist nicht vorgesehen.") };
    }
    const checked = await this.checkTasks(tx, job.projectId, input.tasks);
    if (!checked.ok) {
      return { ...base, outcome: failure(checked.error) };
    }
    const [project] = await tx.select({ required: projects.planApprovalRequired }).from(projects).where(eq(projects.id, job.projectId)).limit(1);
    const approvalRequired = project?.required ?? true;
    const [plan] = await tx
      .insert(plans)
      .values({ projectId: job.projectId, coordinatorJobId: job.id, status: "proposed", summary: input.summary })
      .returning();
    if (plan === undefined) {
      throw new Error("Plan nicht angelegt.");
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
    const pointer = await this.chat.insert(tx, {
      projectId: job.projectId,
      threadId: null, chatId: job.chatId,
      kind: "system",
      body: `Plan von #${String(job.number)} (@${job.agentHandle}): ${sentence(firstLine(input.summary))} ${approvalRequired ? "Wartet auf Freigabe." : "Wird ausgeführt."}`,
    });
    // Beide Nachrichten zeigen die Plan-Karte: im Thread des Koordinators und im Hauptkanal (Freigabe ohne Umweg).
    await tx.update(plans).set({ messageId: message.id, pointerMessageId: pointer.id }).where(eq(plans.id, plan.id));
    const notes: ChatMessageRow[] = [message, pointer];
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

  /** Eine Ansicht des Plans für einen Benutzer (Schaltflächen je nach Rechten). */
  async get(membership: WorkspaceMembership, projectId: string, planId: string): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const plan = await this.findPlan(projectId, planId);
    return this.view(plan, membership);
  }

  /** Freigabe durch einen Menschen (FR-KOOR-03): legt die Jobs mit ihren Abhängigkeiten an. Nur solange der Plan wartet. */
  async approve(membership: WorkspaceMembership, projectId: string, planId: string): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const effects = await this.db.transaction(async (tx) => {
      const plan = await this.lockPlan(tx, projectId, planId);
      if (plan.status !== "proposed") {
        throw new ConflictException("Der Plan wartet nicht (mehr) auf Freigabe.");
      }
      const coordinator = await this.coordinatorJobOf(tx, plan);
      const tasks = await this.loadTasks(tx, plan.id);
      const checked = await this.checkTasks(tx, projectId, tasks.map(toInput));
      if (!checked.ok) {
        throw new ConflictException(checked.error);
      }
      const approver = await this.nameOf(tx, membership.userId);
      const started = await this.start(tx, plan, coordinator.createdByUserId, { userId: membership.userId, name: approver ?? "einem Mitglied" });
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

  /** Ablehnung: der Plan wird nicht ausgeführt; der Thread bekommt einen Hinweis. */
  async reject(membership: WorkspaceMembership, projectId: string, planId: string): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const note = await this.db.transaction(async (tx) => {
      const plan = await this.lockPlan(tx, projectId, planId);
      if (plan.status !== "proposed") {
        throw new ConflictException("Der Plan wartet nicht (mehr) auf Freigabe.");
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
      return { messageIds: planMessageIds(plan), job, text: `Plan abgelehnt von ${rejecter ?? "einem Mitglied"}.` };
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
    return this.get(membership, projectId, planId);
  }

  /**
   * Bearbeitung vor der Freigabe (FR-KOOR-04): die Teilaufgaben werden durch die übergebene Liste ersetzt (entfernen,
   * Ziel oder Auftrag ändern). Berechtigt sind Owner, Admins und der Auftraggeber des Koordinator-Laufs.
   */
  async edit(membership: WorkspaceMembership, projectId: string, planId: string, request: EditPlanRequest): Promise<Plan> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const messageIds = await this.db.transaction(async (tx) => {
      const plan = await this.lockPlan(tx, projectId, planId);
      const coordinator = await this.coordinatorJobOf(tx, plan);
      if (!mayChangePlan(membership, coordinator.createdByUserId)) {
        throw new ConflictException("Nur Owner, Admins oder der Auftraggeber des Koordinator-Laufs können den Plan ändern.");
      }
      if (plan.status !== "proposed") {
        throw new ConflictException("Der Plan kann nach der Freigabe nicht mehr geändert werden.");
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
        await tx.update(chatMessages).set({ body: renderPlanBody({ summary: plan.summary, tasks: request.tasks }) }).where(eq(chatMessages.id, plan.messageId));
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

  /** Einstellungen des Koordinators: Freigabepflicht und Prompt (FR-KOOR-01/03). */
  async settings(workspaceId: string, projectId: string): Promise<CoordinatorSettings> {
    const [project] = await this.db.select({ id: projects.id, required: projects.planApprovalRequired, maxParallelJobs: projects.maxParallelJobs }).from(projects).where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId))).limit(1);
    if (project === undefined) {
      throw new NotFoundException("Projekt nicht gefunden.");
    }
    const agent = await coordinatorAgentOf(this.db, projectId);
    if (agent === undefined) {
      throw new ConflictException("Das Projekt hat keinen Koordinator.");
    }
    return { planApprovalRequired: project.required, maxParallelJobs: project.maxParallelJobs, prompt: effectiveCoordinatorPrompt(agent.rolePrompt), handle: agent.handle, capability: agent.capability, model: agent.model };
  }

  /** Speichert die Einstellungen (nur Owner und Admins, im Controller geprüft). */
  async updateSettings(membership: WorkspaceMembership, projectId: string, request: UpdateCoordinatorSettingsRequest): Promise<CoordinatorSettings> {
    await requireProject(this.db, membership.workspaceId, projectId);
    await this.db.transaction(async (tx) => {
      await tx.update(projects).set({ planApprovalRequired: request.planApprovalRequired, maxParallelJobs: request.maxParallelJobs }).where(eq(projects.id, projectId));
      const agent = await coordinatorAgentOf(tx, projectId);
      if (agent === undefined) {
        throw new ConflictException("Das Projekt hat keinen Koordinator.");
      }
      await tx.update(projectAgents).set({ rolePrompt: request.prompt, model: request.model }).where(eq(projectAgents.id, agent.id));
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "coordinator.settings_changed",
        target: { projectId, number: 0 },
      });
    });
    return this.settings(membership.workspaceId, projectId);
  }

  /** Meldet die Ergebnisse einer Aktion nach dem Commit: Nachrichten, geänderte Nachrichten, Jobs und das Scheduling. */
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
   * Startet einen Plan: legt je Teilaufgabe einen Job an, in Abhängigkeitsreihenfolge, mit Wurzelnachricht im Hauptkanal
   * "Plan-Schritt <key>: …". Die Jobs gehören dem Menschen, der den Koordinator ausgelöst hat (FR-KOOR-03).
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
        throw new ConflictException("Teilaufgabe nicht auflösbar.");
      }
      const root = await this.chat.insert(tx, {
        projectId: plan.projectId,
        threadId: null, chatId: coordinator.chatId,
        kind: "agent",
        authorAgentId: coordinator.agentId ?? undefined,
        body: `Plan-Schritt ${key} (Plan von #${String(coordinator.number)}): ${task.instruction}`,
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
        // Alle Aufträge eines Plans veröffentlichen auf einen Branch: ein Pull Request pro Plan.
        branch: planBranchName(coordinator.number),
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
        ? `Plan ohne Freigabe gestartet: ${String(jobIds.length)} Aufträge angelegt.`
        : `Plan freigegeben von ${approval.name}: ${String(jobIds.length)} Aufträge angelegt.`;
    notes.push(await this.chat.insert(tx, { projectId: plan.projectId, threadId: coordinator.threadRootMessageId, kind: "job_status", body: text, jobId: coordinator.id }));
    const updated = planMessageIds(plan);
    return { outcome: { ok: true, result: { tool: "propose_plan", planId: plan.id, status: "executing" } }, projectId: plan.projectId, notes, updatedMessageIds: updated, jobIds };
  }

  /** Prüft Ziele und Repositories aller Teilaufgaben; die Meldung ist für Claude oder den Endpunkt gedacht. */
  private async checkTasks(executor: Database | Transaction, projectId: string, tasks: readonly PlanTaskInput[]): Promise<TaskCheck> {
    const repositories = new Set(await this.repositoryAliases(executor, projectId));
    const targets = new Map<string, ResolvedTarget>();
    const aliasesByKey = new Map<string, readonly string[]>();
    for (const task of tasks) {
      const target = await resolveTarget(executor, projectId, task.target);
      if (target === undefined) {
        return { ok: false, error: `Unbekanntes Ziel @${task.target} (Teilaufgabe «${task.key}»). Nur Teams und Agents des Projekts sind möglich.` };
      }
      const unknown = task.repositories.find((alias) => !repositories.has(alias));
      if (unknown !== undefined) {
        return { ok: false, error: `Unbekanntes Repository «${unknown}» (Teilaufgabe «${task.key}»).` };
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
      throw new NotFoundException("Plan nicht gefunden.");
    }
    return plan;
  }

  private async lockPlan(tx: Transaction, projectId: string, planId: string): Promise<PlanRow> {
    const [plan] = await tx.select().from(plans).where(and(eq(plans.id, planId), eq(plans.projectId, projectId))).limit(1).for("update");
    if (plan === undefined) {
      throw new NotFoundException("Plan nicht gefunden.");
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
      throw new NotFoundException("Koordinator-Lauf nicht gefunden.");
    }
    return job;
  }

  private async nameOf(executor: Database | Transaction, userId: string): Promise<string | undefined> {
    const [row] = await executor.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    return row?.name;
  }

  /** Die Ansicht eines Plans mit dem Stand jeder Teilaufgabe. */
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
        jobStatus: row.job?.status ?? null,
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
      canEdit: membership !== undefined && open && mayChangePlan(membership, coordinator.createdByUserId),
      canApprove: membership !== undefined && open,
    };
  }
}

/** Der Vorschlag als Teilaufgabe-Eingabe (für die Prüfung beim Freigeben). */
function toInput(row: { key: string; target: string; instruction: string; repositoryAliases: string[]; dependsOn: string[] }): PlanTaskInput {
  return { key: row.key, target: row.target, instruction: row.instruction, repositories: row.repositoryAliases, dependsOn: row.dependsOn };
}

/** Reihenfolge der Teilaufgaben: Vorgänger zuerst (die Eingabe ist azyklisch, geprüft beim Vorschlag). */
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

/** Der Text des Plans im Thread: Zusammenfassung und je Teilaufgabe Ziel, Auftrag, Repositories und Vorgänger. */
export function renderPlanBody(plan: { readonly summary: string; readonly tasks: readonly PlanTaskInput[] }): string {
  const lines = [`Plan: ${plan.summary}`, ""];
  for (const task of plan.tasks) {
    const repos = task.repositories.length === 0 ? "" : ` [Repositories: ${task.repositories.join(", ")}]`;
    const after = task.dependsOn.length === 0 ? "" : ` (nach: ${task.dependsOn.join(", ")})`;
    lines.push(`- ${task.key} → @${task.target}: ${task.instruction}${repos}${after}`);
  }
  return lines.join("\n");
}

/** Schliesst einen Satz mit einem Punkt ab, falls er kein Satzzeichen hat. */
function sentence(text: string): string {
  return /[.!?:…]$/.test(text) || text === "" ? text : `${text}.`;
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? "";
}

function failure(error: string): AgentOutcome {
  return { ok: false, error };
}

