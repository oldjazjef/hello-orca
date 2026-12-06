import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type AssignJobMessage,
  type CancelJobMessage,
  type HostJobStatus,
  type Job,
  type JobListResponse,
  JOB_LIST_LIMIT,
  DEFAULT_JOB_LIMITS,
  jobBranchName,
  jobCommitTrailer,
  type JobStatusMessage,
  type JobStatus,
  type RepositorySpec,
} from "@orca/protocol";
import { and, asc, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AuditService } from "../audit/audit.service.js";
import type { MentionTarget } from "../chat/mentions.service.js";
import { ChatService } from "../chat/chat.service.js";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { teamPromptText } from "../teams/team-views.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type ChatMessageRow, chatMessages, hosts, type JobRow, jobs, type ProjectAgentRow, type ProjectTeamRow, projectRepositories, projects, runners, users } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { MANAGER_ROLES, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { JobScheduler } from "./job-scheduler.js";

const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];
const RUNNER_BOUND_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];

export interface NewJobFromMention {
  readonly projectId: string;
  readonly message: ChatMessageRow;
  readonly target: MentionTarget;
  readonly createdByUserId: string;
}

/**
 * Jobs (FR-JOB-01..04, 07, 08, 11): anlegen aus Chat-Nachrichten, Statuswechsel vom Host, Abbruch, Anzeige.
 * Die Zuweisung selbst macht der `JobScheduler`; dieser Dienst löst sie aus und hält die Statusübergänge fest.
 */
@Injectable()
export class JobsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly scheduler: JobScheduler,
    private readonly audit: AuditService,
  ) {}

  /**
   * Legt den Job zu einer Hauptkanal-Nachricht an (FR-CHAT-03). Bei einem Team ist der erste Agent des Teams der
   * Ziel-Agent. Der Job bekommt die nächste Nummer des Projekts, den Branch `orca/job-<nummer>` und die
   * Nachricht als Thread-Wurzel. `undefined`, wenn das Team keinen Agent hat.
   */
  async createFromMention(tx: Transaction, input: NewJobFromMention): Promise<JobRow | undefined> {
    const agent: ProjectAgentRow | undefined = input.target.kind === "agent" ? input.target.agent : input.target.agents[0];
    const team: ProjectTeamRow = input.target.team;
    if (agent === undefined) {
      return undefined;
    }
    const [counter] = await tx
      .update(projects)
      .set({ jobCounter: sql`${projects.jobCounter} + 1` })
      .where(eq(projects.id, input.projectId))
      .returning({ jobCounter: projects.jobCounter });
    if (counter === undefined) {
      throw new NotFoundException("Projekt nicht gefunden.");
    }
    const number = counter.jobCounter;
    // Ohne eigene Liste darf der Agent alle Repositories des Projekts nutzen.
    const aliases =
      agent.repositoryAliases.length > 0
        ? agent.repositoryAliases
        : (await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, input.projectId))).map((row) => row.alias);
    const [job] = await tx
      .insert(jobs)
      .values({
        projectId: input.projectId,
        number,
        agentId: agent.id,
        teamId: team.id,
        agentHandle: agent.handle,
        agentName: agent.name,
        teamName: team.name,
        capability: agent.capability,
        teamPrompt: teamPromptText(team),
        agentPrompt: agent.rolePrompt,
        instruction: input.message.body,
        repositoryAliases: aliases,
        createdByUserId: input.createdByUserId,
        threadRootMessageId: input.message.id,
        branch: jobBranchName(number),
      })
      .returning();
    if (job === undefined) {
      throw new Error("Job nicht angelegt.");
    }
    await tx.update(chatMessages).set({ jobId: job.id }).where(eq(chatMessages.id, input.message.id));
    return job;
  }

  async list(workspaceId: string, projectId: string): Promise<JobListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    const rows = await this.selectViews(eq(jobs.projectId, projectId)).orderBy(desc(jobs.number)).limit(JOB_LIST_LIMIT);
    return { jobs: rows.map(toJob) };
  }

  /** Ein Job mit Runner, Host und Besitzer (FR-JOB-11); `undefined`, wenn es ihn nicht gibt. */
  async view(jobId: string): Promise<Job | undefined> {
    const [row] = await this.selectViews(eq(jobs.id, jobId)).limit(1);
    return row === undefined ? undefined : toJob(row);
  }

  /** Wie `view`, aber nur für Jobs des angegebenen Projekts im Workspace (sonst 404). */
  async get(workspaceId: string, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, workspaceId, projectId);
    const [row] = await this.selectViews(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId))).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    return toJob(row);
  }

  /** Abbruch (FR-JOB-08): Ersteller, Runner-Besitzer, Workspace-Owner und -Admins. Der Host bekommt `cancelJob`. */
  async cancel(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const [row] = await this.db
      .select({ job: jobs, hostId: hosts.id, runnerOwnerId: runners.ownerUserId })
      .from(jobs)
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .leftJoin(hosts, eq(hosts.id, runners.hostId))
      .where(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    const isManager = MANAGER_ROLES.includes(membership.role);
    const allowed = isManager || row.job.createdByUserId === membership.userId || row.runnerOwnerId === membership.userId;
    if (!allowed) {
      throw new ForbiddenException("Nur der Ersteller, der Besitzer des Runners oder ein Admin kann diesen Job abbrechen.");
    }
    if (!ACTIVE_JOB_STATUSES.includes(row.job.status)) {
      throw new ConflictException("Der Job ist bereits abgeschlossen.");
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(jobs)
        .set({ status: "cancelled", finishedAt: now })
        .where(and(eq(jobs.id, jobId), inArray(jobs.status, ACTIVE_JOB_STATUSES)))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        throw new ConflictException("Der Job hat sich inzwischen geändert; bitte neu laden.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "job.cancelled",
        target: { jobId, projectId, number: row.job.number },
      });
    });
    if (row.hostId !== null && row.job.runnerId !== null) {
      await this.pubsub.publish({ type: "hostCancelJob", hostId: row.hostId, jobId });
    }
    await this.chat.post({
      projectId,
      threadId: row.job.threadRootMessageId,
      kind: "job_status",
      body: `Job #${String(row.job.number)} wurde abgebrochen.`,
      jobId,
    });
    await this.announce(projectId, jobId);
    await this.scheduler.schedule(projectId);
    const view = await this.view(jobId);
    if (view === undefined) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    return view;
  }

  /** Die `assignJob`-Nachricht für einen dem Host zugewiesenen Job; `undefined`, wenn der Job nicht (mehr) auf diesem Host liegt. */
  async assignMessage(hostId: string, jobId: string): Promise<AssignJobMessage | undefined> {
    const [row] = await this.db
      .select({ job: jobs, runnerId: runners.id })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, jobId), eq(jobs.status, "assigned"), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    const repositories = await this.repositoriesFor(row.job.projectId, row.job.repositoryAliases);
    return {
      type: "assignJob",
      jobId: row.job.id,
      jobNumber: row.job.number,
      projectId: row.job.projectId,
      runnerId: row.runnerId,
      branch: row.job.branch,
      repositories,
      prompt: { team: row.job.teamPrompt, agent: row.job.agentPrompt, instruction: row.job.instruction },
      limits: DEFAULT_JOB_LIMITS,
      commitTrailer: jobCommitTrailer(row.job.number),
    };
  }

  /** Die `cancelJob`-Nachricht für den Host, wenn der Job noch auf diesem Host liegt. */
  async cancelMessage(hostId: string, jobId: string): Promise<CancelJobMessage | undefined> {
    const [row] = await this.db
      .select({ runnerId: runners.id })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, jobId), eq(runners.hostId, hostId)))
      .limit(1);
    return row === undefined ? undefined : { type: "cancelJob", jobId, runnerId: row.runnerId };
  }

  /**
   * Übernimmt einen Statusbericht des Hosts (FR-JOB-07). Ungültige Übergänge und Meldungen zu fremden Jobs werden
   * ignoriert; der Übergang ist eine bedingte Aktualisierung, damit ein paralleler Abbruch nicht überschrieben wird.
   */
  async applyHostStatus(hostId: string, message: JobStatusMessage): Promise<void> {
    const [row] = await this.db
      .select({ job: jobs })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, message.jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      return;
    }
    const next = nextStatus(row.job.status, message.status);
    if (next === undefined) {
      return;
    }
    const now = new Date();
    const terminal = isTerminal(next);
    const updated = await this.db
      .update(jobs)
      .set({
        status: next,
        ...(next === "running" ? { startedAt: now } : {}),
        ...(terminal ? { finishedAt: now, error: next === "failed" ? (message.error ?? null) : null } : {}),
      })
      .where(and(eq(jobs.id, row.job.id), eq(jobs.status, row.job.status)))
      .returning({ id: jobs.id });
    if (updated.length === 0) {
      return;
    }
    await this.chat.post({
      projectId: row.job.projectId,
      threadId: row.job.threadRootMessageId,
      kind: "job_status",
      body: statusText(row.job.number, next, message.error),
      jobId: row.job.id,
    });
    await this.announce(row.job.projectId, row.job.id);
    if (terminal) {
      await this.scheduler.schedule(row.job.projectId);
    }
  }

  /**
   * Runner sind weg (gestoppt, ausgefallen, Host offline): ihre laufenden Jobs gehen zurück in die Queue (FR-RUN-06).
   */
  async releaseRunners(runnerIds: readonly string[], reason: string): Promise<void> {
    if (runnerIds.length === 0) {
      return;
    }
    const released = await this.db
      .update(jobs)
      .set({ status: "queued", runnerId: null, startedAt: null, queueReason: null })
      .where(and(inArray(jobs.runnerId, [...runnerIds]), inArray(jobs.status, RUNNER_BOUND_STATUSES)))
      .returning();
    const projectIds = new Set<string>();
    for (const job of released) {
      projectIds.add(job.projectId);
      await this.chat.post({
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
        kind: "job_status",
        body: `Runner nicht mehr verfügbar (${reason}): Job #${String(job.number)} wird neu eingeplant.`,
        jobId: job.id,
      });
      await this.announce(job.projectId, job.id);
    }
    for (const projectId of projectIds) {
      await this.scheduler.schedule(projectId);
    }
  }

  /**
   * Ein Host ist (wieder) verbunden: Zuweisungen, die er nicht bestätigt hat, nochmals senden und die Projekte
   * seiner Runner neu einplanen.
   */
  async onHostOnline(hostId: string): Promise<void> {
    const assigned = await this.db
      .select({ jobId: jobs.id })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(runners.hostId, hostId), eq(jobs.status, "assigned")));
    for (const row of assigned) {
      await this.pubsub.publish({ type: "hostAssignJob", hostId, jobId: row.jobId });
    }
    const projectRows = await this.db
      .selectDistinct({ projectId: runners.projectId })
      .from(runners)
      .where(and(eq(runners.hostId, hostId), eq(runners.state, "running")));
    for (const row of projectRows) {
      await this.scheduler.schedule(row.projectId);
    }
  }

  /** Meldet einen Job als geändert (Stream-Abonnenten laden ihn neu). */
  async announce(projectId: string, jobId: string): Promise<void> {
    await this.pubsub.publish({ type: "jobUpdated", projectId, jobId });
  }

  private async repositoriesFor(projectId: string, aliases: readonly string[]): Promise<RepositorySpec[]> {
    const rows = await this.db
      .select({ alias: projectRepositories.alias, url: projectRepositories.url, defaultBranch: projectRepositories.defaultBranch })
      .from(projectRepositories)
      .where(and(eq(projectRepositories.projectId, projectId), aliases.length > 0 ? inArray(projectRepositories.alias, [...aliases]) : undefined))
      .orderBy(asc(projectRepositories.alias));
    return rows;
  }

  private selectViews(where: SQL | undefined) {
    const owners = alias(users, "runner_owners");
    const creators = alias(users, "job_creators");
    return this.db
      .select({ job: jobs, hostName: hosts.name, runnerOwnerName: owners.displayName, createdByName: creators.displayName })
      .from(jobs)
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .leftJoin(hosts, eq(hosts.id, runners.hostId))
      .leftJoin(owners, eq(owners.id, runners.ownerUserId))
      .leftJoin(creators, eq(creators.id, jobs.createdByUserId))
      .where(where);
  }
}

/** Die Message-Projektion des Jobs für die Anzeige (FR-JOB-11). */
export function toJob(row: { job: JobRow; hostName: string | null; runnerOwnerName: string | null; createdByName: string | null }): Job {
  const { job } = row;
  return {
    id: job.id,
    projectId: job.projectId,
    number: job.number,
    agentId: job.agentId,
    agentHandle: job.agentHandle,
    agentName: job.agentName,
    teamId: job.teamId,
    teamName: job.teamName,
    instruction: job.instruction,
    repositoryAliases: job.repositoryAliases,
    createdById: job.createdByUserId,
    createdByName: row.createdByName,
    priority: job.priority,
    status: job.status,
    runnerId: job.runnerId,
    hostName: row.hostName,
    runnerOwnerName: row.runnerOwnerName,
    queueReason: job.queueReason,
    error: job.error,
    threadRootMessageId: job.threadRootMessageId,
    branch: job.branch,
    createdAt: toIso(job.createdAt),
    startedAt: job.startedAt === null ? null : toIso(job.startedAt),
    finishedAt: job.finishedAt === null ? null : toIso(job.finishedAt),
  };
}

export function isTerminal(status: JobStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

/** Erlaubte Statuswechsel, die der Host meldet. `undefined`: der Wechsel ist unzulässig. */
export function nextStatus(current: JobStatus, reported: HostJobStatus): JobStatus | undefined {
  switch (reported) {
    case "running":
      return current === "assigned" ? "running" : undefined;
    case "waiting_for_input":
      return current === "running" ? "waiting_for_input" : undefined;
    case "succeeded":
    case "failed":
    case "cancelled":
      return RUNNER_BOUND_STATUSES.includes(current) ? reported : undefined;
  }
}

function statusText(number: number, status: JobStatus, error: string | undefined): string {
  const label = `Job #${String(number)}`;
  switch (status) {
    case "running":
      return `${label} läuft.`;
    case "waiting_for_input":
      return `${label} wartet auf eine Antwort.`;
    case "succeeded":
      return `${label} ist erfolgreich abgeschlossen.`;
    case "failed":
      return error === undefined ? `${label} ist fehlgeschlagen.` : `${label} ist fehlgeschlagen: ${error}`;
    case "cancelled":
      return `${label} wurde abgebrochen.`;
    case "queued":
    case "assigned":
      return `${label}: ${status}.`;
  }
}
