import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  type ArchiveJobFlowRequest,
  type AssignJobMessage,
  type ChangeSetStatus,
  type CancelJobMessage,
  type HostJobStatus,
  type Job,
  type JobReply,
  type JobDetail,
  type JobListResponse,
  JOB_LIST_LIMIT,
  SIDEBAR_JOBS_RECENT_DAYS,
  type SidebarJobListResponse,
  type SidebarPullRequest,
  JobOutputChunk,
  type JobOutputEntry,
  type JobOutputMessage,
  type JobOutputPage,
  type JobOutputQuery,
  type JobRepository,
  type JobResultMessage,
  jobBranchName,
  jobCommitTrailer,
  type JobStatusMessage,
  type JobStatus,
  LOGIN_PROVIDER_LABELS,
  type LoginProvider,
  type RepositorySpec,
} from "@orca/protocol";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { HarnessService } from "../harness/harness.service.js";
import { AgentToolsService } from "../agent-tools/agent-tools.service.js";
import { AuditService } from "../audit/audit.service.js";
import { changeSetViewOf, loadChangeSetContext } from "../change-sets/change-set-loader.js";
import { pullRequestNumber } from "../change-sets/change-set-rules.js";
import type { MentionTarget } from "../chat/mentions.service.js";
import { ChatService } from "../chat/chat.service.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { requireProject } from "../common/project-lookup.js";
import { formatUtcClock, toIso } from "../common/time.js";
import { teamPromptText } from "../teams/team-views.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import {
  agentQuestions,
  type ChatMessageRow,
  changeSets,
  chatMessages,
  hosts,
  jobDependencies,
  type JobOutputRow,
  type JobRepositoryRow,
  type JobRow,
  jobOutput,
  jobRepositories,
  jobs,
  plans,
  planTasks,
  type ProjectAgentRow,
  type ProjectTeamRow,
  projectRepositories,
  projects,
  projectTeams,
  runners,
  usageLimits,
  users,
} from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { activityOf } from "./job-activity.js";
import { giveUpText, recoveryDecision, recoveryFailedText, recoveryInstruction, recoveryRootText, recoveryTeamPrompt, threadReplyInstruction, threadReplyRootText, threadReplyTeamPrompt } from "./job-recovery.js";
import { mayManageJob } from "./job-permissions.js";
import { type ReviewFacts, reviewFailedText, reviewInstruction, reviewRootText, reviewTeamPrompt } from "../change-sets/change-set-review.js";
import { JobScheduler } from "./job-scheduler.js";
import { capabilityLabel, usageLimitReason } from "./scheduling.js";
import { coordinatorAgentOf, mayChangePlan, type ResolvedTarget, resolveTarget, teamOverviews } from "../plans/coordinator.js";
import { loadProjectStatus, projectStatusText } from "../plans/project-status.js";
import { PlanProgressService, planMessageIds } from "../plans/plan-progress.service.js";

const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];
/** Change Sets, an denen noch etwas zu tun ist; solche Jobs zeigt die Seitenleiste unabhängig vom Alter. */
const UNRESOLVED_CHANGE_SET_STATUSES: readonly ChangeSetStatus[] = ["open", "approved", "merging", "partially_merged", "conflict", "failed"];
/** Höchstens so viele Jobs liefert die Seitenleiste «Läufe». */
const SIDEBAR_JOB_LIMIT = 200;
const RUNNER_BOUND_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];
/** Meldung älterer Hosts, die ein Nutzungslimit nur im Fehlertext melden (ohne `usageLimit`). */
const USAGE_LIMIT_ERROR = /^Nutzungslimit erreicht/i;
/** Zuschlag auf den gemeldeten Zeitpunkt der Rücksetzung, damit der Job nicht auf die Sekunde genau startet. */
const USAGE_LIMIT_GRACE_MS = 60_000;
/**
 * Status, in denen das Zeitlimit greift (FR-JOB-09): der Job liegt beim Host und hat noch kein Ergebnis. Auch während
 * einer Frage an einen Menschen (`waiting_for_input`) läuft die Zeit weiter: Das Zeitlimit zählt ab der Zuweisung.
 */
const WATCHED_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];
/** Wie viele Blöcke rückwärts nach dem letzten Text gesucht werden, wenn der Host keine Zusammenfassung meldet. */
const TEXT_LOOKBACK_ROWS = 50;

export interface NewJobFromMention {
  readonly projectId: string;
  readonly message: ChatMessageRow;
  readonly target: MentionTarget;
  readonly createdByUserId: string;
  /** Auftragstext; ohne Angabe der Text der Nachricht (mit angehängten Dateien ergänzt um deren Pfade). */
  readonly instruction?: string | undefined;
}

/** Ein Folgeauftrag aus einer Thread-Antwort, die ein Team oder einen Agent erwähnt. */
export interface NewFollowUp {
  readonly projectId: string;
  /** Wurzel des Threads, in dem die Antwort steht (die Thread-Wurzel des ursprünglichen Jobs). */
  readonly threadRootId: string;
  readonly message: ChatMessageRow;
  readonly target: MentionTarget;
  readonly createdByUserId: string;
  /** Auftragstext; ohne Angabe der Text der Nachricht. */
  readonly instruction?: string | undefined;
}

/** Alles, was ein neuer Job braucht; die Wurzelnachricht ist schon gespeichert (`insertJob`). */
export interface NewJobSpec {
  readonly projectId: string;
  readonly agent: ProjectAgentRow;
  readonly team: ProjectTeamRow;
  readonly instruction: string;
  readonly repositoryAliases: readonly string[];
  readonly createdByUserId: string | null;
  readonly threadRoot: ChatMessageRow;
  /** Team-Prompt; ohne Angabe der Prompt des Teams. */
  readonly teamPrompt?: string | undefined;
  readonly coordinator?: boolean | undefined;
  readonly requestedByJobId?: string | undefined;
  readonly requestDepth?: number | undefined;
  /** Vorgänger-Jobs, die erfolgreich sein müssen (FR-JOB-12). */
  readonly dependsOn?: readonly string[] | undefined;
  /**
   * Branch, auf den der Job veröffentlicht; ohne Angabe ein eigener (`orca/job-<n>`). Jobs mit demselben Branch teilen
   * sich einen Pull Request (Plan, abhängiger Auftrag, Folgeauftrag).
   */
  readonly branch?: string | undefined;
  /** Fehleranalyse des Koordinators: der fehlgeschlagene Job, um den sich der Lauf kümmert. */
  readonly recoversJobId?: string | undefined;
  /** Freigabe durch den Koordinator: der Job, dessen Change Set der Lauf beurteilt. */
  readonly reviewsJobId?: string | undefined;
  /** Folgeauftrag: der Job, an dessen Sitzung dieser anknüpft (Plugin «Sitzung fortsetzen»). */
  readonly continuesJobId?: string | undefined;
}

/** Ein Freigabe-Lauf des Koordinators für das Change Set eines Jobs (`startChangeSetReview`). */
export interface NewChangeSetReview {
  /** Der Job, dessen Change Set beurteilt wird. */
  readonly jobId: string;
  readonly facts: ReviewFacts;
  /** Der Mensch, der im Hauptchat erwähnt wird (Ersteller des Jobs); `undefined` ohne Erwähnung. */
  readonly mention?: { readonly id: string; readonly handle: string } | undefined;
}

/** Was sich bei einem neuen Versuch ändern darf (`createRetry`). */
export interface RetryOptions {
  /** Wem der neue Job gehört (Ersteller). */
  readonly createdByUserId: string | null;
  /** Angepasster Auftrag; ohne Angabe der ursprüngliche. */
  readonly instruction?: string | undefined;
  /** Anderer Agent bzw. anderes Team; ohne Angabe derselbe Agent. */
  readonly target?: ResolvedTarget | undefined;
  /** Der Koordinator-Lauf, der den Versuch gestartet hat. */
  readonly requestedByJobId?: string | undefined;
}

/** Die Job-Zeile mit dem Host und dem Besitzer des Runners (sofern noch zugeordnet). */
interface JobAccessRow {
  readonly job: JobRow;
  readonly hostId: string | null;
  readonly runnerOwnerId: string | null;
}

/**
 * Jobs (FR-JOB-01..04, 06, 07, 08, 09, 10, 11, MERGE-01/02): anlegen aus Chat-Nachrichten, Ausgabe und Ergebnis
 * vom Host, Abbruch, erneuter Versuch, Zeitlimit und Anzeige. Die Zuweisung selbst macht der `JobScheduler`;
 * dieser Dienst löst sie aus und hält die Statusübergänge fest.
 */
@Injectable()
export class JobsService {
  private readonly logger = new Logger("Jobs");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly chat: ChatService,
    private readonly scheduler: JobScheduler,
    private readonly audit: AuditService,
    private readonly agents: AgentToolsService,
    private readonly planProgress: PlanProgressService,
    private readonly harness: HarnessService,
  ) {}

  /**
   * Legt den Job zu einer Hauptkanal-Nachricht an (FR-CHAT-03). Bei einem Team ist der erste Agent des Teams der
   * Ziel-Agent. Die Nachricht wird Wurzel des Job-Threads. `undefined`, wenn das Team keinen Agent hat.
   */
  async createFromMention(tx: Transaction, input: NewJobFromMention): Promise<JobRow | undefined> {
    const agent: ProjectAgentRow | undefined = input.target.kind === "agent" ? input.target.agent : input.target.agents[0];
    const team: ProjectTeamRow = input.target.team;
    if (agent === undefined) {
      return undefined;
    }
    return this.insertJob(tx, {
      projectId: input.projectId,
      agent,
      team,
      instruction: input.instruction ?? input.message.body,
      repositoryAliases: await this.repositoryAliasesFor(tx, input.projectId, agent),
      createdByUserId: input.createdByUserId,
      threadRoot: input.message,
    });
  }

  /**
   * Folgeauftrag (Erwähnung eines Agents oder Teams im Thread eines Jobs): Der neue Job setzt den Branch des Jobs fort,
   * sein Ergebnis landet also im selben Pull Request. Er bekommt eine eigene Wurzelnachricht im Hauptkanal, im alten
   * Thread steht ein Hinweis. `undefined`, wenn der Thread keinem gewöhnlichen Job gehört (z. B. dem Koordinator) oder
   * das Team keinen Agent hat.
   */
  async createFollowUp(tx: Transaction, input: NewFollowUp): Promise<{ job: JobRow; notes: ChatMessageRow[] } | undefined> {
    const agent: ProjectAgentRow | undefined = input.target.kind === "agent" ? input.target.agent : input.target.agents[0];
    if (agent === undefined || agent.coordinator) {
      return undefined;
    }
    const [origin] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, input.projectId), eq(jobs.threadRootMessageId, input.threadRootId)))
      .limit(1);
    if (origin === undefined || origin.coordinator) {
      return undefined;
    }
    const text = input.instruction ?? input.message.body;
    const headline = firstLineOf(text);
    const root = await this.chat.insert(tx, {
      projectId: input.projectId,
      threadId: null, chatId: origin.chatId,
      kind: "system",
      body: `Folgeauftrag zu #${String(origin.number)} an @${agent.handle}: ${headline}`,
    });
    const aliases = origin.repositoryAliases.length > 0 ? origin.repositoryAliases : await this.repositoryAliasesFor(tx, input.projectId, agent);
    const job = await this.insertJob(tx, {
      projectId: input.projectId,
      agent,
      team: input.target.team,
      instruction: `${text}\n\n(Folgeauftrag zu Job #${String(origin.number)}: «${firstLineOf(origin.instruction)}». Dein Branch enthält dessen Stand; dein Ergebnis landet im selben Pull Request.)`,
      repositoryAliases: aliases,
      createdByUserId: input.createdByUserId,
      threadRoot: root,
      branch: origin.branch,
      continuesJobId: origin.id,
    });
    const note = await this.chat.insert(tx, {
      projectId: input.projectId,
      threadId: origin.threadRootMessageId,
      kind: "system",
      body: `Folgeauftrag: #${String(job.number)} (@${agent.handle}, gleicher Branch «${origin.branch}»)`,
    });
    return { job, notes: [root, note] };
  }

  /**
   * Legt einen Job mit Nummer, Branch und Prompt an (gemeinsame Stelle für Chat, `request_job`, Pläne und den Koordinator).
   * Die Wurzelnachricht ist bereits gespeichert; sie bekommt den Job als `jobId`. Abhängigkeiten (FR-JOB-12) sind vorher
   * geprüft: `dependsOn` nennt Jobs desselben Projekts. Läuft in der Transaktion des Aufrufers.
   */
  async insertJob(tx: Transaction, spec: NewJobSpec): Promise<JobRow> {
    const [counter] = await tx
      .update(projects)
      .set({ jobCounter: sql`${projects.jobCounter} + 1` })
      .where(eq(projects.id, spec.projectId))
      .returning({ jobCounter: projects.jobCounter });
    if (counter === undefined) {
      throw new NotFoundException("Projekt nicht gefunden.");
    }
    const number = counter.jobCounter;
    const [job] = await tx
      .insert(jobs)
      .values({
        projectId: spec.projectId,
        number,
        agentId: spec.agent.id,
        teamId: spec.team.id,
        agentHandle: spec.agent.handle,
        agentName: spec.agent.name,
        teamName: spec.team.name,
        capability: spec.agent.capability,
        permissionMode: spec.agent.permissionMode,
        allowedCommands: spec.agent.allowedCommands,
        model: spec.agent.model,
        teamPrompt: spec.teamPrompt ?? teamPromptText(spec.team),
        agentPrompt: spec.agent.rolePrompt,
        instruction: spec.instruction,
        repositoryAliases: [...spec.repositoryAliases],
        createdByUserId: spec.createdByUserId,
        threadRootMessageId: spec.threadRoot.id,
        chatId: spec.threadRoot.chatId,
        branch: spec.branch ?? jobBranchName(number),
        timeoutMs: this.config.jobLimits.timeoutMs,
        maxTurns: this.config.jobLimits.maxTurns,
        coordinator: spec.coordinator ?? false,
        requestedByJobId: spec.requestedByJobId ?? null,
        requestDepth: spec.requestDepth ?? 0,
        recoversJobId: spec.recoversJobId ?? null,
        reviewsJobId: spec.reviewsJobId ?? null,
        continuesJobId: spec.continuesJobId ?? null,
      })
      .returning();
    if (job === undefined) {
      throw new Error("Job nicht angelegt.");
    }
    await tx.update(chatMessages).set({ jobId: job.id }).where(eq(chatMessages.id, spec.threadRoot.id));
    if (spec.dependsOn !== undefined && spec.dependsOn.length > 0) {
      await tx.insert(jobDependencies).values(spec.dependsOn.map((dependsOnJobId) => ({ jobId: job.id, dependsOnJobId })));
    }
    return job;
  }

  /** Repositories eines Agents; ohne eigene Liste alle Repositories des Projekts. */
  async repositoryAliasesFor(tx: Database | Transaction, projectId: string, agent: Pick<ProjectAgentRow, "repositoryAliases">): Promise<string[]> {
    if (agent.repositoryAliases.length > 0) {
      return agent.repositoryAliases;
    }
    const rows = await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, projectId));
    return rows.map((row) => row.alias);
  }

  /**
   * Umverteilen eines wartenden Jobs (FR-KOOR-04): der Job geht an ein anderes Team bzw. einen anderen Agent. Nur
   * Jobs in der Queue, nicht Koordinator-Jobs. Berechtigt sind Owner, Admins und der Ersteller des Jobs.
   */
  async retarget(membership: WorkspaceMembership, projectId: string, jobId: string, handle: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayChangePlan(membership, row.job.createdByUserId)) {
      throw new ForbiddenException("Nur Owner, Admins oder der Ersteller des Jobs können ihn einem anderen Agent zuweisen.");
    }
    if (row.job.coordinator) {
      throw new ConflictException("Der Koordinator-Lauf kann nicht umverteilt werden.");
    }
    if (row.job.status !== "queued") {
      throw new ConflictException("Nur wartende Jobs können einem anderen Agent zugewiesen werden.");
    }
    const target = await resolveTarget(this.db, projectId, handle);
    if (target === undefined) {
      throw new BadRequestException(`Kein Team oder Agent mit dem Handle @${handle} im Projekt.`);
    }
    const aliases = await this.repositoryAliasesFor(this.db, projectId, target.agent);
    const updated = await this.db.transaction(async (tx) => {
      const rows = await tx
        .update(jobs)
        .set({
          agentId: target.agent.id,
          teamId: target.team.id,
          agentHandle: target.agent.handle,
          agentName: target.agent.name,
          teamName: target.team.name,
          capability: target.agent.capability,
          permissionMode: target.agent.permissionMode,
          allowedCommands: target.agent.allowedCommands,
          model: target.agent.model,
          teamPrompt: teamPromptText(target.team),
          agentPrompt: target.agent.rolePrompt,
          repositoryAliases: aliases,
        })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, "queued")))
        .returning({ id: jobs.id });
      if (rows.length === 0) {
        throw new ConflictException("Der Job hat sich inzwischen geändert; bitte neu laden.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "job.retargeted",
        target: { jobId, projectId, number: row.job.number },
      });
      return true;
    });
    if (updated) {
      await this.chat.post({
        projectId,
        threadId: row.job.threadRootMessageId,
        kind: "job_status",
        body: `Job #${String(row.job.number)} wurde @${target.agent.handle} zugewiesen.`,
        jobId,
      });
      await this.announce(projectId, jobId);
      await this.scheduler.schedule(projectId);
    }
    return this.requireView(jobId);
  }

  async list(workspaceId: string, projectId: string): Promise<JobListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    const rows = await this.selectViews(eq(jobs.projectId, projectId)).orderBy(desc(jobs.number), desc(jobs.attempt)).limit(JOB_LIST_LIMIT);
    return { jobs: rows.map(toJob) };
  }

  /**
   * Archiviert einen Ablauf im Reiter «Jobs» oder holt ihn zurück (nur Darstellung): setzt `flow_archived_at` der Jobs.
   * Status, Branches und Change Sets bleiben unberührt; jedes Mitglied darf das, weil es nur die Ansicht betrifft.
   */
  async archiveFlow(workspaceId: string, projectId: string, request: ArchiveJobFlowRequest): Promise<JobListResponse> {
    await requireProject(this.db, workspaceId, projectId);
    const jobIds = [...new Set(request.jobIds)];
    const updated = await this.db
      .update(jobs)
      .set({ flowArchivedAt: request.archived ? new Date() : null })
      .where(and(eq(jobs.projectId, projectId), inArray(jobs.id, jobIds)))
      .returning({ id: jobs.id });
    if (updated.length === 0) {
      throw new NotFoundException("Keiner dieser Jobs gehört zum Projekt.");
    }
    for (const row of updated) {
      await this.announce(projectId, row.id);
    }
    const rows = await this.selectViews(and(eq(jobs.projectId, projectId), inArray(jobs.id, updated.map((row) => row.id))));
    return { jobs: rows.map(toJob) };
  }

  /**
   * Jobs des Workspaces für die Seitenleiste «Läufe», projektübergreifend: alle offenen Jobs, abgeschlossene der letzten
   * Tage und ältere, deren Change Set noch offen ist. Pro Jobnummer nur der neueste Versuch; Projekte im Archiv fehlen.
   * Neueste zuerst, mit den Pull Requests jedes Jobs.
   */
  async listSidebar(workspaceId: string): Promise<SidebarJobListResponse> {
    const workspaceProjects = this.db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt)));
    const since = new Date(Date.now() - SIDEBAR_JOBS_RECENT_DAYS * 24 * 60 * 60 * 1000);
    const newestAttempt = sql`not exists (select 1 from ${jobs} as newer where newer.project_id = ${jobs.projectId} and newer.number = ${jobs.number} and newer.attempt > ${jobs.attempt})`;
    const rows = await this.selectViews(
      and(
        inArray(jobs.projectId, workspaceProjects),
        newestAttempt,
        or(
          inArray(jobs.status, [...ACTIVE_JOB_STATUSES]),
          gte(jobs.finishedAt, since),
          and(isNull(jobs.closedAt), inArray(changeSets.status, [...UNRESOLVED_CHANGE_SET_STATUSES])),
        ),
      ),
    )
      .orderBy(desc(sql`coalesce(${jobs.finishedAt}, ${jobs.startedAt}, ${jobs.createdAt})`), desc(jobs.id))
      .limit(SIDEBAR_JOB_LIMIT);
    const ids = rows.map((row) => row.job.id);
    const repositories =
      ids.length === 0
        ? []
        : await this.db
            .select({ jobId: jobRepositories.jobId, url: jobRepositories.pullRequestUrl, state: jobRepositories.prState })
            .from(jobRepositories)
            .where(and(inArray(jobRepositories.jobId, ids), isNotNull(jobRepositories.pullRequestUrl)))
            .orderBy(asc(jobRepositories.alias));
    const pullRequests = new Map<string, SidebarPullRequest[]>();
    for (const repository of repositories) {
      const number = repository.url === null ? null : pullRequestNumber(repository.url);
      if (repository.url === null || number === null) {
        continue;
      }
      const list = pullRequests.get(repository.jobId) ?? [];
      if (!list.some((entry) => entry.url === repository.url)) {
        list.push({ number, url: repository.url, state: repository.state });
      }
      pullRequests.set(repository.jobId, list);
    }
    return { jobs: rows.map((row) => ({ ...toJob(row), pullRequests: pullRequests.get(row.job.id) ?? [] })) };
  }

  /** Ein Job mit Runner, Host und Besitzer (FR-JOB-11); `undefined`, wenn es ihn nicht gibt. */
  async view(jobId: string): Promise<Job | undefined> {
    const [row] = await this.selectViews(eq(jobs.id, jobId)).limit(1);
    return row === undefined ? undefined : toJob(row);
  }

  /** Wie `view`, aber nur für Jobs des angegebenen Projekts im Workspace (sonst 404), mit Change Set (FR-MERGE-02). */
  async get(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<JobDetail> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const [row] = await this.selectViews(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId))).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    const context = await loadChangeSetContext(this.db, jobId);
    return {
      ...toJob(row),
      repositories: await this.repositoriesOf(jobId),
      summaryLength: row.job.summary === null ? null : row.job.summary.length,
      changeSet: context === undefined ? null : changeSetViewOf(context, membership),
    };
  }

  /** Ausgabe eines Jobs ab `afterSeq` (FR-JOB-06), Cursor-Paginierung über `seq` (FR-SRV-09). */
  async output(workspaceId: string, projectId: string, jobId: string, query: JobOutputQuery): Promise<JobOutputPage> {
    await requireProject(this.db, workspaceId, projectId);
    const [job] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId)))
      .limit(1);
    if (job === undefined) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    const rows = await this.db
      .select()
      .from(jobOutput)
      .where(and(eq(jobOutput.jobId, jobId), gt(jobOutput.seq, query.afterSeq)))
      .orderBy(asc(jobOutput.seq))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      entries: page.map(toOutputEntry),
      nextAfterSeq: rows.length > query.limit && last !== undefined ? last.seq : null,
    };
  }

  /** Abbruch (FR-JOB-08): Ersteller, Runner-Besitzer, Workspace-Owner und -Admins. Der Host bekommt `cancelJob`. */
  async cancel(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayAct(membership, row)) {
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
    await this.agents.closeOpenQuestions(jobId, "Der Job wurde abgebrochen.");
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
    await this.planProgress.jobFinished(jobId);
    await this.scheduler.schedule(projectId);
    return this.requireView(jobId);
  }

  /**
   * Schliesst einen Job im Auftrag des Koordinators (`close_job`, `close_plan`), in dessen Transaktion: Die Arbeit ist
   * erledigt, ersetzt oder nicht mehr nötig. Läuft oder wartet der Job noch, wird er abgebrochen; was danach ausserhalb
   * der Datenbank zu tun ist (Host, offene Fragen, Plan, Scheduler), erledigt `afterCoordinatorClose`. Im Thread des Jobs
   * steht der Grund.
   */
  async closeForCoordinator(tx: Transaction, row: JobRow, input: { readonly reason: string; readonly coordinatorNumber: number; readonly now: Date }): Promise<{ readonly cancelled: boolean; readonly note: ChatMessageRow }> {
    const cancelled = ACTIVE_JOB_STATUSES.includes(row.status);
    const updated = await tx
      .update(jobs)
      .set(
        cancelled
          ? { status: "cancelled", finishedAt: input.now, queueReason: null, closedAt: input.now, closeReason: input.reason }
          : { closedAt: input.now, closeReason: input.reason },
      )
      .where(and(eq(jobs.id, row.id), eq(jobs.status, row.status), isNull(jobs.closedAt)))
      .returning({ id: jobs.id });
    if (updated.length === 0) {
      throw new ConflictException(`Job #${String(row.number)} hat sich inzwischen geändert.`);
    }
    const what = cancelled ? "abgebrochen und geschlossen" : "geschlossen";
    const note = await this.chat.insert(tx, {
      projectId: row.projectId,
      threadId: row.threadRootMessageId,
      kind: "system",
      body: `Job #${String(row.number)} wurde vom Koordinator (#${String(input.coordinatorNumber)}) ${what}: ${input.reason}`,
      jobId: row.id,
    });
    return { cancelled, note };
  }

  /** Folgen von `closeForCoordinator` nach der Transaktion für die abgebrochenen Jobs: Host, offene Fragen, Plan, Scheduler. */
  async afterCoordinatorClose(projectId: string, cancelledJobIds: readonly string[]): Promise<void> {
    if (cancelledJobIds.length === 0) {
      return;
    }
    const rows = await this.db
      .select({ id: jobs.id, runnerId: jobs.runnerId, hostId: runners.hostId })
      .from(jobs)
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .where(inArray(jobs.id, [...cancelledJobIds]));
    for (const row of rows) {
      await this.agents.closeOpenQuestions(row.id, "Der Job wurde vom Koordinator geschlossen.");
      if (row.hostId !== null && row.runnerId !== null) {
        await this.pubsub.publish({ type: "hostCancelJob", hostId: row.hostId, jobId: row.id });
      }
      await this.planProgress.jobFinished(row.id);
    }
    await this.scheduler.schedule(projectId);
  }

  /**
   * Erneuter Versuch (FR-JOB-10) für fehlgeschlagene oder abgebrochene Jobs. Der neue Job übernimmt Agent, Auftrag,
   * Repositories und Limits, bekommt eine neue Nummer und Branch und verweist auf den ursprünglichen Job.
   * Thread-Entscheidung: Die Thread-Wurzel ist je Job eindeutig. Im alten Thread steht ein Hinweis, der neue Job
   * bekommt eine eigene Systemnachricht im Hauptkanal als Wurzel. Berechtigt sind dieselben Rollen wie beim Abbruch.
   */
  async retry(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayAct(membership, row)) {
      throw new ForbiddenException("Nur der Ersteller, der Besitzer des Runners oder ein Admin kann diesen Job erneut starten.");
    }
    const origin = row.job;
    if (origin.status !== "failed" && origin.status !== "cancelled") {
      throw new ConflictException("Nur fehlgeschlagene oder abgebrochene Jobs können erneut gestartet werden.");
    }
    if (origin.coordinator) {
      throw new ConflictException("Ein Koordinator-Lauf wird nicht erneut gestartet; bitte den Auftrag erneut im Chat stellen.");
    }
    const created = await this.db.transaction((tx) => this.createRetry(tx, origin, { createdByUserId: membership.userId }));
    await this.chat.announce(created.notes);
    await this.chat.announceUpdated(created.updatedMessageIds.map((id) => ({ id, projectId })));
    await this.announce(projectId, created.job.id);
    await this.scheduler.schedule(projectId);
    return this.requireView(created.job.id);
  }

  /**
   * Legt den neuen Versuch eines fehlgeschlagenen oder abgebrochenen Jobs an (Mensch per «Erneut versuchen» oder der
   * Koordinator per `retry_job`). Er übernimmt Branch, Limits und Repositories; Agent und Auftrag können sich ändern.
   * Wer auf den alten Job wartet (Abhängigkeiten, Plan-Teilaufgabe), wartet danach auf den neuen: So laufen die übrigen
   * Jobs weiter, sobald der neue Versuch erfolgreich ist. Ein schon als fehlgeschlagen gemeldeter Plan läuft wieder.
   */
  async createRetry(tx: Transaction, origin: JobRow, options: RetryOptions): Promise<{ job: JobRow; notes: ChatMessageRow[]; updatedMessageIds: string[] }> {
    const projectId = origin.projectId;
    // Der neue Versuch behält die Nummer; nur der Versuch zählt hoch (Sperre auf dem Projekt gegen doppelte Versuche).
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
    const [latest] = await tx
      .select({ attempt: sql<number>`max(${jobs.attempt})` })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.number, origin.number)));
    const number = origin.number;
    const attempt = (latest?.attempt ?? origin.attempt) + 1;
    const agent = options.target?.agent;
    const team = options.target?.team;
    const agentHandle = agent?.handle ?? origin.agentHandle;
    const details = [options.instruction === undefined ? undefined : "angepasster Auftrag", agent === undefined ? undefined : `an @${agentHandle}`].filter((part): part is string => part !== undefined);
    const note = await this.chat.insert(tx, {
      projectId,
      threadId: origin.threadRootMessageId,
      kind: "system",
      body: `Neuer Versuch gestartet: #${String(number)}, Versuch ${String(attempt)}${details.length === 0 ? "" : ` (${details.join(", ")})`}.`,
    });
    const root = await this.chat.insert(tx, {
      projectId,
      threadId: null, chatId: origin.chatId,
      kind: "system",
      body: `Job #${String(number)}, Versuch ${String(attempt)}${details.length === 0 ? "" : ` (${details.join(", ")})`}.`,
    });
    const [job] = await tx
      .insert(jobs)
      .values({
        projectId,
        number,
        attempt,
        agentId: agent?.id ?? origin.agentId,
        teamId: team?.id ?? origin.teamId,
        agentHandle,
        agentName: agent?.name ?? origin.agentName,
        teamName: team?.name ?? origin.teamName,
        capability: agent?.capability ?? origin.capability,
        permissionMode: agent?.permissionMode ?? origin.permissionMode,
        allowedCommands: agent?.allowedCommands ?? origin.allowedCommands,
        model: agent === undefined ? origin.model : agent.model,
        teamPrompt: team === undefined ? origin.teamPrompt : teamPromptText(team),
        agentPrompt: agent?.rolePrompt ?? origin.agentPrompt,
        instruction: options.instruction ?? origin.instruction,
        repositoryAliases: origin.repositoryAliases,
        createdByUserId: options.createdByUserId,
        threadRootMessageId: root.id,
        // Derselbe Branch: Was der erste Versuch schon veröffentlicht hat, bleibt im selben Pull Request.
        branch: origin.branch,
        existingBranch: origin.existingBranch,
        timeoutMs: origin.timeoutMs,
        maxTurns: origin.maxTurns,
        retryOfJobId: origin.id,
        continuesJobId: origin.id,
        requestedByJobId: options.requestedByJobId ?? origin.requestedByJobId,
        requestDepth: origin.requestDepth,
      })
      .returning();
    if (job === undefined) {
      throw new Error("Job nicht angelegt.");
    }
    await tx.update(chatMessages).set({ jobId: job.id }).where(eq(chatMessages.id, root.id));
    // Vorgänger des alten Jobs gelten auch für den neuen; wer auf den alten wartete, wartet jetzt auf den neuen.
    const predecessors = await tx.select({ dependsOnJobId: jobDependencies.dependsOnJobId }).from(jobDependencies).where(eq(jobDependencies.jobId, origin.id));
    if (predecessors.length > 0) {
      await tx.insert(jobDependencies).values(predecessors.map((row) => ({ jobId: job.id, dependsOnJobId: row.dependsOnJobId }))).onConflictDoNothing();
    }
    await tx.update(jobDependencies).set({ dependsOnJobId: job.id }).where(eq(jobDependencies.dependsOnJobId, origin.id));
    const tasks = await tx.update(planTasks).set({ jobId: job.id }).where(eq(planTasks.jobId, origin.id)).returning({ planId: planTasks.planId });
    const updatedMessageIds: string[] = [];
    for (const task of tasks) {
      const [plan] = await tx.select().from(plans).where(eq(plans.id, task.planId)).limit(1);
      if (plan === undefined) {
        continue;
      }
      if (plan.status === "failed") {
        await tx.update(plans).set({ status: "executing" }).where(eq(plans.id, plan.id));
      }
      updatedMessageIds.push(...planMessageIds(plan));
    }
    return { job, notes: [note, root], updatedMessageIds };
  }

  /**
   * Fehlerbehandlung durch den Koordinator: Ist ein Job fehlgeschlagen, auf den ein laufender Plan oder andere Jobs
   * warten, startet hier ein Koordinator-Lauf «Fehleranalyse» (`recoversJobId`). Er sieht Fehler, letzte Ausgabe und
   * Auftrag und startet den Job per `retry_job` neu. Nach `RECOVERY_MAX_ATTEMPTS` neuen Versuchen fragt hello-orca im
   * Hauptchat einen Menschen. Läuft vor der Bewertung des Plans, damit der Plan während der Analyse nicht als
   * fehlgeschlagen endet. Fehler hier dürfen das Ergebnis des Jobs nicht verhindern; sie landen im Log.
   */
  async startRecovery(jobId: string): Promise<void> {
    try {
      await this.tryStartRecovery(jobId);
    } catch (error: unknown) {
      this.logger.error(`Fehleranalyse für Job ${jobId} nicht gestartet: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async tryStartRecovery(jobId: string): Promise<void> {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (job?.status !== "failed") {
      return;
    }
    if (job.coordinator) {
      // Die Fehleranalyse selbst ist fehlgeschlagen: kein weiterer Lauf, ein Mensch muss ran.
      if (job.reviewsJobId !== null) {
        const [reviewed] = await this.db.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, job.reviewsJobId)).limit(1);
        if (reviewed !== undefined) {
          await this.chat.post({ projectId: job.projectId, threadId: null, chatId: job.chatId, kind: "system", body: reviewFailedText(job.number, reviewed.number), jobId: job.reviewsJobId });
        }
      }
      if (job.recoversJobId !== null) {
        const [failed] = await this.db.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, job.recoversJobId)).limit(1);
        if (failed !== undefined) {
          await this.chat.post({ projectId: job.projectId, threadId: null, chatId: job.chatId, kind: "system", body: recoveryFailedText(job.number, failed.number) });
        }
      }
      return;
    }
    const [task] = await this.db
      .select({ key: planTasks.key })
      .from(planTasks)
      .innerJoin(plans, eq(plans.id, planTasks.planId))
      .where(and(eq(planTasks.jobId, job.id), eq(plans.status, "executing")))
      .limit(1);
    const waiting = await this.db
      .select({ number: jobs.number })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.jobId))
      .where(and(eq(jobDependencies.dependsOnJobId, job.id), eq(jobs.status, "queued")))
      .orderBy(asc(jobs.number));
    const [running] = await this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.recoversJobId, job.id)).limit(1);
    // Wie oft die Aufgabe schon neu versucht wurde: Versuch 1 ist der erste Lauf.
    const attempts = job.attempt - 1;
    const decision = recoveryDecision({
      status: job.status,
      coordinator: job.coordinator,
      error: job.error,
      attempts,
      awaited: task !== undefined || waiting.length > 0,
      recovering: running !== undefined,
    });
    const facts = {
      number: job.number,
      agentHandle: job.agentHandle,
      planTaskKey: task?.key,
      waitingJobNumbers: waiting.map((row) => row.number),
    };
    if (decision === "give_up") {
      await this.chat.post({ projectId: job.projectId, threadId: null, chatId: job.chatId, kind: "system", body: giveUpText(facts) });
      return;
    }
    if (decision !== "start") {
      return;
    }
    const lastOutput = await this.lastTextOutput(job.id);
    const created = await this.db.transaction(async (tx) => {
      const agent = await coordinatorAgentOf(tx, job.projectId);
      if (agent === undefined) {
        return undefined;
      }
      const [team] = await tx.select().from(projectTeams).where(eq(projectTeams.id, agent.teamId)).limit(1);
      if (team === undefined) {
        return undefined;
      }
      // Gegen doppelten Start (zwei Replikas, Ergebnis und Zeitwächter gleichzeitig): der Job wird gesperrt.
      const [locked] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, job.id)).for("update");
      const [again] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.recoversJobId, job.id)).limit(1);
      if (locked === undefined || again !== undefined) {
        return undefined;
      }
      const root = await this.chat.insert(tx, { projectId: job.projectId, threadId: null, chatId: job.chatId, kind: "agent", authorAgentId: agent.id, body: recoveryRootText(facts) });
      const repositories = (await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, job.projectId)).orderBy(asc(projectRepositories.alias))).map((row) => row.alias);
      const recovery = await this.insertJob(tx, {
        projectId: job.projectId,
        agent,
        team,
        instruction: recoveryInstruction({ ...facts, instruction: job.instruction, error: job.error, lastOutput, attempt: attempts + 1 }),
        repositoryAliases: repositories,
        createdByUserId: job.createdByUserId,
        threadRoot: root,
        teamPrompt: recoveryTeamPrompt(await teamOverviews(tx, job.projectId), job.number),
        coordinator: true,
        recoversJobId: job.id,
      });
      const note = await this.chat.insert(tx, { projectId: job.projectId, threadId: job.threadRootMessageId, kind: "system", body: `Der Koordinator kümmert sich: Fehleranalyse #${String(recovery.number)}` });
      return { recovery, notes: [root, note] };
    });
    if (created === undefined) {
      return;
    }
    await this.chat.announce(created.notes);
    await this.announce(job.projectId, created.recovery.id);
    await this.scheduler.schedule(job.projectId);
  }

  /**
   * Freigabe über den Koordinator: Braucht ein fertiges Change Set eine Entscheidung, startet hier ein Koordinator-Lauf
   * «Freigabe» (`reviewsJobId`). Er mergt per `merge_change_set`, wenn die Projekt-Einstellungen das decken, sonst fragt
   * er im Hauptchat nach. Höchstens ein offener Lauf je Change Set. `false`, wenn kein Lauf gestartet wurde (kein
   * Koordinator, schon einer offen); der Aufrufer meldet dann selbst im Chat.
   */
  async startChangeSetReview(input: NewChangeSetReview): Promise<boolean> {
    const created = await this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, input.jobId)).for("update");
      if (job === undefined) {
        return undefined;
      }
      const [open] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.reviewsJobId, job.id), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
        .limit(1);
      if (open !== undefined) {
        return undefined;
      }
      const agent = await coordinatorAgentOf(tx, job.projectId);
      if (agent === undefined) {
        return undefined;
      }
      const [team] = await tx.select().from(projectTeams).where(eq(projectTeams.id, agent.teamId)).limit(1);
      if (team === undefined) {
        return undefined;
      }
      const root = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: null, chatId: job.chatId,
        kind: "agent",
        authorAgentId: agent.id,
        body: reviewRootText(input.facts),
        mentions: input.mention === undefined ? [] : [{ kind: "user", id: input.mention.id, handle: input.mention.handle }],
      });
      const review = await this.insertJob(tx, {
        projectId: job.projectId,
        agent,
        team,
        instruction: reviewInstruction(input.facts),
        repositoryAliases: job.repositoryAliases,
        createdByUserId: job.createdByUserId,
        threadRoot: root,
        teamPrompt: reviewTeamPrompt(),
        coordinator: true,
        reviewsJobId: job.id,
      });
      const note = await this.chat.insert(tx, { projectId: job.projectId, threadId: job.threadRootMessageId, kind: "system", body: `Der Koordinator prüft die Freigabe: #${String(review.number)}` });
      return { projectId: job.projectId, review, notes: [root, note] };
    });
    if (created === undefined) {
      return false;
    }
    await this.chat.announce(created.notes);
    await this.announce(created.projectId, created.review.id);
    await this.announce(created.projectId, input.jobId);
    await this.scheduler.schedule(created.projectId);
    return true;
  }

  /**
   * Ein Mensch schreibt ohne Erwähnung im Thread eines Jobs, der gerade nicht läuft (wartet, fehlgeschlagen, fertig): Die
   * Nachricht ginge sonst ins Leere. Der Koordinator antwortet im selben Thread und kann Hänger selbst lösen
   * (`release_job`, `retry_job`). Seine Wurzel ist eine Systemnachricht im Thread; alles, was er schreibt, landet dort.
   * `undefined`, wenn der Thread keinem passenden Job gehört oder der Job läuft (dann liest der Agent selbst mit).
   */
  async createThreadReply(tx: Transaction, input: { readonly projectId: string; readonly threadRootId: string; readonly message: ChatMessageRow; readonly createdByUserId: string }): Promise<{ job: JobRow; notes: ChatMessageRow[] } | undefined> {
    const [origin] = await tx.select().from(jobs).where(and(eq(jobs.projectId, input.projectId), eq(jobs.threadRootMessageId, input.threadRootId))).limit(1);
    if (origin === undefined || origin.coordinator || RUNNER_BOUND_STATUSES.includes(origin.status)) {
      return undefined;
    }
    const agent = await coordinatorAgentOf(tx, input.projectId);
    if (agent === undefined) {
      return undefined;
    }
    const [team] = await tx.select().from(projectTeams).where(eq(projectTeams.id, agent.teamId)).limit(1);
    if (team === undefined) {
      return undefined;
    }
    const predecessors = await tx
      .select({ number: jobs.number, status: jobs.status })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(eq(jobDependencies.jobId, origin.id))
      .orderBy(asc(jobs.number));
    const recent = await tx
      .select({ kind: chatMessages.kind, body: chatMessages.body, author: users.displayName })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .where(and(eq(chatMessages.threadId, input.threadRootId), sql`${chatMessages.id} <> ${input.message.id}`))
      .orderBy(desc(chatMessages.seq))
      .limit(10);
    const root = await this.chat.insert(tx, { projectId: input.projectId, threadId: input.threadRootId, kind: "system", body: threadReplyRootText(origin.number) });
    const repositories = (await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, input.projectId)).orderBy(asc(projectRepositories.alias))).map((row) => row.alias);
    const job = await this.insertJob(tx, {
      projectId: input.projectId,
      agent,
      team,
      instruction: threadReplyInstruction(input.message.body, {
        number: origin.number,
        attempt: origin.attempt,
        agentHandle: origin.agentHandle,
        status: origin.status,
        queueReason: origin.queueReason,
        error: origin.error,
        instruction: origin.instruction,
        predecessors,
        recentMessages: recent.reverse().map((row) => `${row.author ?? (row.kind === "agent" ? "Agent" : "System")}: ${row.body}`),
      }),
      repositoryAliases: repositories,
      createdByUserId: input.createdByUserId,
      threadRoot: root,
      teamPrompt: threadReplyTeamPrompt(await teamOverviews(tx, input.projectId)),
      coordinator: true,
    });
    return { job, notes: [root] };
  }

  /**
   * Konfliktjob (FR-MERGE-05): Derselbe Agent arbeitet auf dem bestehenden Branch des Jobs (`existingBranch`), merged die
   * Basis-Branches hinein und löst die Konflikte. Der Job bekommt eine neue Nummer und einen Thread; berechtigt sind die
   * Rollen wie beim erneuten Versuch. Nur möglich, wenn das Change Set im Zustand `conflict` ist.
   */
  async resolveConflicts(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayAct(membership, row)) {
      throw new ForbiddenException("Nur der Ersteller, der Besitzer des Runners oder ein Admin kann den Konflikt lösen lassen.");
    }
    const [changeSet] = await this.db.select({ status: changeSets.status }).from(changeSets).where(eq(changeSets.jobId, jobId)).limit(1);
    if (changeSet?.status !== "conflict") {
      throw new ConflictException("Konfliktlösung ist nur bei einem Merge-Konflikt möglich.");
    }
    return this.startConflictJob(projectId, row.job, membership.userId);
  }

  /**
   * Auto-Merge (Projekteinstellung): hello-orca startet bei einem Merge-Konflikt selbst einen Konfliktjob, ohne Klick.
   * Höchstens ein Versuch je Kette: Ist der Job selbst schon ein Konfliktjob oder läuft für den Branch bereits einer,
   * startet nichts (`undefined`), damit ein ungelöster Konflikt keine Endlosschleife auslöst. Der Konfliktjob läuft im
   * Namen des Erstellers des ursprünglichen Jobs.
   */
  async autoResolveConflicts(projectId: string, jobId: string): Promise<Job | undefined> {
    const [origin] = await this.db.select().from(jobs).where(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId))).limit(1);
    if (origin === undefined || origin.existingBranch) {
      return undefined;
    }
    const [changeSet] = await this.db.select({ status: changeSets.status }).from(changeSets).where(eq(changeSets.jobId, jobId)).limit(1);
    if (changeSet?.status !== "conflict") {
      return undefined;
    }
    const [running] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.branch, origin.branch), eq(jobs.existingBranch, true), inArray(jobs.status, [...ACTIVE_JOB_STATUSES])))
      .limit(1);
    if (running !== undefined) {
      return undefined;
    }
    return this.startConflictJob(projectId, origin, origin.createdByUserId);
  }

  /** Legt den Konfliktjob für `origin` an (Thread-Hinweis, Hauptkanal, Queue). */
  private async startConflictJob(projectId: string, origin: JobRow, createdByUserId: string | null): Promise<Job> {
    const jobId = origin.id;
    const members = await this.db
      .select({ alias: jobRepositories.alias })
      .from(jobRepositories)
      .where(and(eq(jobRepositories.jobId, jobId), eq(jobRepositories.pushed, true)))
      .orderBy(asc(jobRepositories.alias));
    const aliases = members.map((member) => member.alias);
    const defaults = await this.db
      .select({ alias: projectRepositories.alias, defaultBranch: projectRepositories.defaultBranch })
      .from(projectRepositories)
      .where(and(eq(projectRepositories.projectId, projectId), inArray(projectRepositories.alias, aliases)))
      .orderBy(asc(projectRepositories.alias));
    const created = await this.db.transaction(async (tx) => {
      const [counter] = await tx
        .update(projects)
        .set({ jobCounter: sql`${projects.jobCounter} + 1` })
        .where(eq(projects.id, projectId))
        .returning({ jobCounter: projects.jobCounter });
      if (counter === undefined) {
        throw new NotFoundException("Projekt nicht gefunden.");
      }
      const number = counter.jobCounter;
      const note = await this.chat.insert(tx, { projectId, threadId: origin.threadRootMessageId, kind: "system", body: `Konfliktlösung: #${String(number)}` });
      const root = await this.chat.insert(tx, {
        projectId,
        threadId: null, chatId: origin.chatId,
        kind: "system",
        body: `Job #${String(number)} (Konfliktlösung für #${String(origin.number)}).`,
      });
      const [job] = await tx
        .insert(jobs)
        .values({
          projectId,
          number,
          agentId: origin.agentId,
          teamId: origin.teamId,
          agentHandle: origin.agentHandle,
          agentName: origin.agentName,
          teamName: origin.teamName,
          capability: origin.capability,
          permissionMode: origin.permissionMode,
          allowedCommands: origin.allowedCommands,
          model: origin.model,
          teamPrompt: origin.teamPrompt,
          agentPrompt: origin.agentPrompt,
          instruction: conflictInstruction(origin.branch, defaults),
          repositoryAliases: aliases,
          createdByUserId,
          threadRootMessageId: root.id,
          branch: origin.branch,
          existingBranch: true,
          timeoutMs: origin.timeoutMs,
          maxTurns: origin.maxTurns,
        })
        .returning();
      if (job === undefined) {
        throw new Error("Job nicht angelegt.");
      }
      await tx.update(chatMessages).set({ jobId: job.id }).where(eq(chatMessages.id, root.id));
      return { job, notes: [note, root] };
    });
    await this.chat.announce(created.notes);
    await this.announce(projectId, created.job.id);
    await this.scheduler.schedule(projectId);
    return this.requireView(created.job.id);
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
    // Branches erfolgreicher Vorgänger: Der Host führt sie in den Branch dieses Jobs zusammen.
    const predecessors = await this.db
      .select({ branch: jobs.branch })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(and(eq(jobDependencies.jobId, row.job.id), eq(jobs.status, "succeeded")))
      .orderBy(asc(jobs.number));
    const baseBranches = predecessors.map((predecessor) => predecessor.branch);
    return {
      type: "assignJob",
      ...(row.job.existingBranch ? { existingBranch: true } : {}),
      ...(baseBranches.length > 0 ? { baseBranches } : {}),
      jobId: row.job.id,
      jobNumber: row.job.number,
      projectId: row.job.projectId,
      runnerId: row.runnerId,
      branch: row.job.branch,
      repositories,
      prompt: { team: await this.teamPromptFor(row.job), agent: row.job.agentPrompt, instruction: row.job.instruction },
      limits: { timeoutMs: row.job.timeoutMs, maxTurns: row.job.maxTurns },
      capability: row.job.capability,
      permissions: { mode: row.job.permissionMode, allowedCommands: row.job.allowedCommands },
      ...(row.job.model === null ? {} : { model: row.job.model }),
      commitTrailer: jobCommitTrailer(row.job.number),
      ...(row.job.coordinator ? { coordinator: true } : {}),
      harness: await this.harness.resolveForJob(row.job),
    };
  }

  /**
   * Der Team-Prompt beim Start: Ein Koordinator-Lauf bekommt zusätzlich den aktuellen Projektstand (Jobs, Pull Requests,
   * Change Sets, Pläne), damit er Fragen nach dem Stand aus den Daten beantwortet statt im Code zu raten. Er wird erst
   * hier gebaut, damit er nach einer Wartezeit in der Queue noch stimmt.
   */
  private async teamPromptFor(job: JobRow): Promise<string> {
    if (!job.coordinator) {
      return job.teamPrompt;
    }
    const status = await loadProjectStatus(this.db, job.projectId, { excludeJobId: job.id });
    return `${job.teamPrompt}\n\n${projectStatusText(status)}`;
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
      await this.startRecovery(row.job.id);
      await this.planProgress.jobFinished(row.job.id);
      await this.scheduler.schedule(row.job.projectId);
    }
  }

  /**
   * Übernimmt die Live-Ausgabe eines Jobs (FR-JOB-06). Jeder Block ist eine Zeile mit `seq`; ein bereits bekannter
   * `seq` (Wiederholung nach einem Reconnect, FR-SRV-09) wird ignoriert und nicht erneut gemeldet.
   */
  async applyOutput(hostId: string, message: JobOutputMessage): Promise<void> {
    const [row] = await this.db
      .select({ jobId: jobs.id, projectId: jobs.projectId })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, message.jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      return;
    }
    const inserted = await this.db
      .insert(jobOutput)
      .values({ jobId: row.jobId, seq: message.seq, chunks: message.chunks })
      .onConflictDoNothing({ target: [jobOutput.jobId, jobOutput.seq] })
      .returning({ seq: jobOutput.seq });
    if (inserted.length === 0) {
      return;
    }
    await this.pubsub.publish({ type: "jobOutput", projectId: row.projectId, jobId: row.jobId, seq: message.seq });
    // Woran der Job gerade arbeitet: nur bei einer Änderung speichern und melden, damit die Karte im Chat mitläuft.
    const activity = activityOf(message.chunks);
    if (activity !== undefined) {
      const changed = await this.db
        .update(jobs)
        .set({ activity })
        .where(and(eq(jobs.id, row.jobId), inArray(jobs.status, RUNNER_BOUND_STATUSES), sql`${jobs.activity} is distinct from ${activity}`))
        .returning({ id: jobs.id });
      if (changed.length > 0) {
        await this.announce(row.projectId, row.jobId);
      }
    }
  }

  /**
   * Endergebnis des Hosts (FR-JOB-07, FR-MERGE-01/02): Status, Zusammenfassung und Change Set werden übernommen; im
   * Thread stehen die Zusammenfassung des Agents und der Stand je Repository. Ergebnisse zu abgebrochenen oder schon
   * abgeschlossenen Jobs bleiben wirkungslos. Bei einem Nutzungslimit (FR-RUN-09) folgt eine Systemnachricht.
   */
  async applyResult(hostId: string, message: JobResultMessage): Promise<void> {
    const [row] = await this.db
      .select({ job: jobs })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, message.jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined || !RUNNER_BOUND_STATUSES.includes(row.job.status)) {
      return;
    }
    const job = row.job;
    if (message.status === "failed" && message.loginRequired !== undefined) {
      await this.waitForLogin(hostId, job, message.loginRequired.provider);
      return;
    }
    if (message.usageLimit !== undefined || (message.status === "failed" && USAGE_LIMIT_ERROR.test(message.error ?? ""))) {
      await this.requeueForUsageLimit(hostId, job, message.usageLimit?.resetsAt ?? null);
      return;
    }
    const error = message.status === "failed" ? (message.error ?? null) : null;
    const applied = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(jobs)
        .set({
          status: message.status,
          finishedAt: new Date(),
          error,
          summary: message.summary ?? null,
          ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
          ...(message.usage === undefined
            ? {}
            : { costUsd: message.usage.costUsd, inputTokens: message.usage.inputTokens, outputTokens: message.usage.outputTokens, cacheTokens: message.usage.cacheTokens }),
        })
        .where(and(eq(jobs.id, job.id), inArray(jobs.status, RUNNER_BOUND_STATUSES)))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        return false;
      }
      if (message.repositories.length > 0) {
        await tx
          .insert(jobRepositories)
          .values(
            message.repositories.map((repository): typeof jobRepositories.$inferInsert => ({
              jobId: job.id,
              alias: repository.alias,
              branch: repository.branch,
              pushed: repository.pushed,
              commitCount: repository.commitCount,
              pullRequestUrl: repository.pullRequestUrl ?? null,
              compareUrl: repository.compareUrl ?? null,
              error: repository.error ?? null,
              prNumber: pullRequestNumber(repository.pullRequestUrl ?? null),
              prState: repository.pullRequestUrl === undefined ? null : "open",
            })),
          )
          .onConflictDoNothing({ target: [jobRepositories.jobId, jobRepositories.alias] });
      }
      return true;
    });
    if (!applied) {
      return;
    }
    await this.agents.closeOpenQuestions(job.id, "Der Job ist beendet.");

    const summary = message.summary?.trim() ?? "";
    const text = summary !== "" ? summary : await this.lastTextOutput(job.id);
    if (text !== undefined && text !== "") {
      await this.chat.post({ projectId: job.projectId, threadId: job.threadRootMessageId, kind: "agent", authorAgentId: job.agentId ?? undefined, body: text, jobId: job.id });
    }
    const repositories = await this.repositoriesOf(job.id);
    await this.chat.post({
      projectId: job.projectId,
      threadId: job.threadRootMessageId,
      kind: "job_status",
      body: resultText(job.number, message.status, error ?? undefined, repositories),
      jobId: job.id,
    });
    await this.announce(job.projectId, job.id);
    await this.startRecovery(job.id);
    await this.planProgress.jobFinished(job.id);
    await this.scheduler.schedule(job.projectId);
  }

  /**
   * Die CLI wurde auf dem Host abgewiesen (Login abgelaufen): Der Job schlägt nicht fehl, sondern geht mit derselben Nummer
   * zurück in die Queue. Der Scheduler gibt ihn keinem Runner dieses Hosts, solange dort der Login als abgelaufen gilt;
   * nach der neuen Anmeldung (oder auf einem anderen Host) läuft er weiter. Ein abgewiesener Login verbraucht keinen
   * Reparaturversuch des Koordinators. Im Hauptchat steht einmal je Host und Anbieter, wer sich wo anmelden muss.
   */
  private async waitForLogin(hostId: string, job: JobRow, provider: LoginProvider): Promise<void> {
    const [host] = await this.db.select({ name: hosts.name, agentLogins: hosts.agentLogins }).from(hosts).where(eq(hosts.id, hostId)).limit(1);
    const hostName = host?.name ?? "unbekannt";
    const label = LOGIN_PROVIDER_LABELS[provider];
    const reason = `Wartet auf Anmeldung: ${label} auf Host ${hostName}`;
    const requeued = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(jobs)
        .set({
          status: "queued",
          runnerId: null,
          startedAt: null,
          assignedAt: null,
          finishedAt: null,
          error: null,
          activity: null,
          usageLimitUntil: null,
          queueReason: reason,
          waitingForLogin: { hostId, hostName, provider },
        })
        .where(and(eq(jobs.id, job.id), inArray(jobs.status, RUNNER_BOUND_STATUSES)))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        return false;
      }
      // Der neue Lauf zählt seine Ausgabe wieder ab 1; die alten Blöcke würden sie sonst als Wiederholung verwerfen.
      await tx.delete(jobOutput).where(eq(jobOutput.jobId, job.id));
      return true;
    });
    if (!requeued) {
      return;
    }
    // Der Host meldet den Status selbst (meist schon vor dem Ergebnis); sonst wird er hier als abgelaufen vermerkt.
    const logins = host?.agentLogins ?? null;
    const alreadyExpired = logins?.some((login) => login.provider === provider && login.state === "expired") === true;
    if (logins !== null && !alreadyExpired) {
      const next = logins.map((login) => (login.provider === provider ? { ...login, state: "expired" as const } : login));
      await this.db.update(hosts).set({ agentLogins: next }).where(eq(hosts.id, hostId));
    }
    await this.agents.closeOpenQuestions(job.id, "Der Job wartet auf eine neue Anmeldung.");
    await this.chat.post({
      projectId: job.projectId,
      threadId: job.threadRootMessageId,
      kind: "job_status",
      body: `${label} ist auf Host ${hostName} nicht mehr angemeldet. Job #${String(job.number)} wartet und läuft nach der neuen Anmeldung automatisch weiter.`,
      jobId: job.id,
    });
    // Eine Meldung im Hauptchat je Projekt, Host und Anbieter: nur, wenn nicht schon ein anderer Job darauf wartet.
    const [otherWaiting] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.projectId, job.projectId),
          eq(jobs.status, "queued"),
          sql`${jobs.id} <> ${job.id}`,
          sql`${jobs.waitingForLogin} ->> 'hostId' = ${hostId}`,
          sql`${jobs.waitingForLogin} ->> 'provider' = ${provider}`,
        ),
      )
      .limit(1);
    if (otherWaiting === undefined) {
      await this.chat.post({
        projectId: job.projectId,
        threadId: null, chatId: null,
        kind: "system",
        body: `${label} ist auf Host ${hostName} abgemeldet. Jobs warten, bis sich der Besitzer des Hosts neu anmeldet: Hosts › Anmeldungen › «${label} anmelden».`,
      });
    }
    await this.announce(job.projectId, job.id);
    await this.scheduler.schedule(job.projectId);
  }

  /**
   * Die CLI eines Jobs hat ihr Nutzungslimit erreicht (FR-RUN-09): Der Job schlägt nicht fehl, sondern geht mit
   * derselben Nummer zurück in die Queue und läuft nach der Rücksetzung automatisch weiter. Das Limit gilt für alle
   * Jobs derselben Capability auf diesem Host (Tabelle `usage_limits`); der Scheduler startet sie dort nicht.
   */
  private async requeueForUsageLimit(hostId: string, job: JobRow, reportedResetsAt: string | null): Promise<void> {
    const now = new Date();
    const reported = reportedResetsAt === null ? undefined : new Date(reportedResetsAt);
    const base = reported !== undefined && reported.getTime() > now.getTime() ? reported : new Date(now.getTime() + this.config.usageLimitFallbackMs);
    const resetsAt = new Date(base.getTime() + USAGE_LIMIT_GRACE_MS);
    const reason = usageLimitReason(job.capability, formatUtcClock(resetsAt, now));
    const outcome = await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ resetsAt: usageLimits.resetsAt })
        .from(usageLimits)
        .where(and(eq(usageLimits.hostId, hostId), eq(usageLimits.capability, job.capability), gt(usageLimits.resetsAt, now)))
        .limit(1);
      const [stored] = await tx
        .insert(usageLimits)
        .values({ hostId, capability: job.capability, resetsAt })
        .onConflictDoUpdate({
          target: [usageLimits.hostId, usageLimits.capability],
          set: { resetsAt: sql`greatest(${usageLimits.resetsAt}, excluded.resets_at)` },
        })
        .returning({ resetsAt: usageLimits.resetsAt });
      const until = stored?.resetsAt ?? resetsAt;
      const updated = await tx
        .update(jobs)
        .set({
          status: "queued",
          runnerId: null,
          startedAt: null,
          assignedAt: null,
          finishedAt: null,
          error: null,
          activity: null,
          usageLimitUntil: until,
          queueReason: reason,
        })
        .where(and(eq(jobs.id, job.id), inArray(jobs.status, RUNNER_BOUND_STATUSES)))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        return undefined;
      }
      // Der neue Lauf zählt seine Ausgabe wieder ab 1; die alten Blöcke würden sie sonst als Wiederholung verwerfen.
      await tx.delete(jobOutput).where(eq(jobOutput.jobId, job.id));
      return { until, first: existing === undefined };
    });
    if (outcome === undefined) {
      return;
    }
    const label = capabilityLabel(job.capability);
    await this.agents.closeOpenQuestions(job.id, "Das Nutzungsvolumen ist aufgebraucht; der Job läuft später von vorn.");
    await this.chat.post({
      projectId: job.projectId,
      threadId: job.threadRootMessageId,
      kind: "job_status",
      body: `Nutzungsvolumen von ${label} aufgebraucht. Job #${String(job.number)} wartet und läuft automatisch weiter, sobald es wieder verfügbar ist.`,
      jobId: job.id,
    });
    if (outcome.first) {
      await this.chat.post({
        projectId: job.projectId,
        threadId: null, chatId: null,
        kind: "system",
        body: `${label} hat das Nutzungsvolumen aufgebraucht. Betroffene Jobs warten und laufen automatisch weiter, sobald es wieder verfügbar ist; die Uhrzeit steht an den Jobs.`,
      });
    }
    await this.announce(job.projectId, job.id);
    await this.scheduler.schedule(job.projectId);
  }

  /** Projekte mit laufenden Runnern auf dem Host neu einplanen (z. B. nach einer neuen Anmeldung). */
  async scheduleHostProjects(hostId: string): Promise<void> {
    const projectRows = await this.db
      .selectDistinct({ projectId: runners.projectId })
      .from(runners)
      .where(and(eq(runners.hostId, hostId), eq(runners.state, "running")));
    for (const row of projectRows) {
      await this.scheduler.schedule(row.projectId);
    }
  }

  /**
   * Zeitwächter, zweiter Teil: Abgelaufene Nutzungslimits werden gelöscht; die Projekte der Runner auf diesen Hosts
   * werden neu eingeplant, damit wartende Jobs wieder starten. `delete … returning` macht das mit mehreren Replikas
   * idempotent: Jede Zeile wird nur von einer Replika abgeholt.
   */
  async releaseUsageLimits(now: Date = new Date()): Promise<void> {
    const released = await this.db.delete(usageLimits).where(lte(usageLimits.resetsAt, now)).returning({ hostId: usageLimits.hostId });
    if (released.length === 0) {
      return;
    }
    const projectRows = await this.db
      .selectDistinct({ projectId: runners.projectId })
      .from(runners)
      .where(and(inArray(runners.hostId, [...new Set(released.map((row) => row.hostId))]), eq(runners.state, "running")));
    for (const row of projectRows) {
      await this.scheduler.schedule(row.projectId);
    }
  }

  /**
   * Zeitwächter (FR-JOB-09): Ein Job in `assigned` oder `running`, der länger als Zeitlimit plus Nachfrist ohne
   * Ergebnis des Hosts ist, wird `failed`; der Host bekommt `cancelJob`, damit der Prozess beendet wird.
   */
  async expireOverdue(now: Date = new Date()): Promise<void> {
    const candidates = await this.db
      .select({ job: jobs, hostId: hosts.id })
      .from(jobs)
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .leftJoin(hosts, eq(hosts.id, runners.hostId))
      .where(and(inArray(jobs.status, WATCHED_STATUSES), isNotNull(jobs.assignedAt)));
    for (const candidate of candidates) {
      const { job } = candidate;
      if (job.assignedAt === null || now.getTime() < job.assignedAt.getTime() + job.timeoutMs + this.config.jobWatchdogGraceMs) {
        continue;
      }
      const reason = `Zeitlimit von ${String(Math.round(job.timeoutMs / 1000))} Sekunden überschritten; der Host hat kein Ergebnis gemeldet.`;
      const updated = await this.db
        .update(jobs)
        .set({ status: "failed", finishedAt: now, error: reason })
        .where(and(eq(jobs.id, job.id), inArray(jobs.status, WATCHED_STATUSES)))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        continue;
      }
      await this.agents.closeOpenQuestions(job.id, "Das Zeitlimit des Jobs wurde überschritten.");
      if (candidate.hostId !== null && job.runnerId !== null) {
        await this.pubsub.publish({ type: "hostCancelJob", hostId: candidate.hostId, jobId: job.id });
      }
      await this.chat.post({ projectId: job.projectId, threadId: job.threadRootMessageId, kind: "job_status", body: statusText(job.number, "failed", reason), jobId: job.id });
      await this.announce(job.projectId, job.id);
      await this.startRecovery(job.id);
      await this.planProgress.jobFinished(job.id);
      await this.scheduler.schedule(job.projectId);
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
      .set({ status: "queued", runnerId: null, startedAt: null, assignedAt: null, queueReason: null, usageLimitUntil: null })
      .where(and(inArray(jobs.runnerId, [...runnerIds]), inArray(jobs.status, RUNNER_BOUND_STATUSES)))
      .returning();
    const projectIds = new Set<string>();
    for (const job of released) {
      projectIds.add(job.projectId);
      await this.agents.closeOpenQuestions(job.id, "Der Runner ist nicht mehr verfügbar.");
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

  /** Der Job mit Host und Besitzer des Runners; 404, wenn er im Projekt nicht existiert. */
  private async accessRow(projectId: string, jobId: string): Promise<JobAccessRow> {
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
    return row;
  }

  private async requireView(jobId: string): Promise<Job> {
    const view = await this.view(jobId);
    if (view === undefined) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    return view;
  }

  private async repositoriesOf(jobId: string): Promise<JobRepository[]> {
    const rows = await this.db.select().from(jobRepositories).where(eq(jobRepositories.jobId, jobId)).orderBy(asc(jobRepositories.alias));
    return rows.map(toRepository);
  }

  /** Der letzte Text-Block der Ausgabe; Grundlage der Agent-Nachricht, wenn der Host keine Zusammenfassung meldet. */
  private async lastTextOutput(jobId: string): Promise<string | undefined> {
    const rows = await this.db.select({ chunks: jobOutput.chunks }).from(jobOutput).where(eq(jobOutput.jobId, jobId)).orderBy(desc(jobOutput.seq)).limit(TEXT_LOOKBACK_ROWS);
    for (const row of rows) {
      const chunks = z.array(JobOutputChunk).parse(row.chunks);
      for (const chunk of [...chunks].reverse()) {
        if (chunk.kind === "text" && chunk.text.trim() !== "") {
          return chunk.text.trim();
        }
      }
    }
    return undefined;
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
      .select({
        job: jobs,
        hostName: hosts.name,
        runnerOwnerName: owners.displayName,
        createdByName: creators.displayName,
        latestReply: latestReplyColumn(),
        changeSetStatus: changeSets.status,
        dependsOnJobIds: dependsOnColumn(),
        plannedByJobId: plannedByColumn(),
      })
      .from(jobs)
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .leftJoin(hosts, eq(hosts.id, runners.hostId))
      .leftJoin(owners, eq(owners.id, runners.ownerUserId))
      .leftJoin(creators, eq(creators.id, jobs.createdByUserId))
      .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
      .where(where);
  }
}

/** Darf der Benutzer den Job abbrechen bzw. erneut starten (FR-JOB-08): Ersteller, Runner-Besitzer, Admins. */
function mayAct(membership: WorkspaceMembership, row: JobAccessRow): boolean {
  return mayManageJob(membership, row.job.createdByUserId, row.runnerOwnerId);
}

/** Auftrag des Konfliktjobs: Basis-Branches der Repositories in den bestehenden Branch mergen und Konflikte lösen. */
function conflictInstruction(branch: string, defaults: readonly { readonly alias: string; readonly defaultBranch: string }[]): string {
  const bases = defaults.map((repository) => `- ${repository.alias}: origin/${repository.defaultBranch}`).join("\n");
  return [
    `Der Branch ${branch} hat Merge-Konflikte mit den Basis-Branches. Arbeite auf dem bestehenden Branch ${branch}, nicht auf einem neuen.`,
    'Hole mit "git fetch origin" den Stand der Basis-Branches, merge sie in den Branch und löse alle Konflikte sinnvoll auf.',
    "Führe danach die Tests aus, soweit möglich, und schliesse den Merge mit einem Commit ab. hello-orca committet und pusht den Branch danach selbst, du musst nicht pushen.",
    "Basis-Branches je Repository:",
    bases,
  ].join("\n");
}

function toOutputEntry(row: JobOutputRow): JobOutputEntry {
  return { seq: row.seq, chunks: z.array(JobOutputChunk).parse(row.chunks), createdAt: toIso(row.createdAt) };
}

function toRepository(row: JobRepositoryRow): JobRepository {
  return {
    alias: row.alias,
    branch: row.branch,
    pushed: row.pushed,
    commitCount: row.commitCount,
    pullRequestUrl: row.pullRequestUrl,
    compareUrl: row.compareUrl,
    error: row.error,
    prNumber: row.prNumber,
    prState: row.prState,
    mergeable: row.mergeable,
    mergeCommitSha: row.mergeCommitSha,
    mergeError: row.mergeError,
    mergeOrder: row.mergeOrder,
  };
}

/** Die neueste Agent-Nachricht im Thread eines Jobs, wie sie die Datenbank als JSON liefert (`created_at` in ms). */
const LatestReplyRow = z.object({ id: z.uuid(), body: z.string(), createdAt: z.number() }).nullable();

/**
 * Unterabfrage: die neueste Agent-Nachricht des Jobs in seinem Thread, ohne Plan-Nachrichten (die zeigt die Plan-Karte)
 * und ohne Fragen (die stehen als eigene Karte im Hauptchat).
 * Index `chat_messages_thread_id_idx` deckt die Suche über den Thread ab.
 */
function latestReplyColumn(): SQL {
  return sql`(
    select json_build_object('id', m.id, 'body', m.body, 'createdAt', (extract(epoch from m.created_at) * 1000)::float8)
    from ${chatMessages} m
    where m.thread_id = ${jobs.threadRootMessageId} and m.job_id = ${jobs.id} and m.kind = 'agent'
      and not exists (select 1 from ${plans} p where p.message_id = m.id)
      and not exists (select 1 from ${agentQuestions} q where q.message_id = m.id)
    order by m.seq desc
    limit 1
  )`;
}

/** Unterabfrage: IDs der direkten Vorgänger (FR-JOB-12) als JSON-Liste; Index `job_dependencies_pk` deckt die Suche ab. */
function dependsOnColumn(): SQL {
  return sql`coalesce((select json_agg(d.depends_on_job_id order by d.depends_on_job_id) from ${jobDependencies} d where d.job_id = ${jobs.id}), '[]'::json)`;
}

/** Unterabfrage: der Koordinator-Lauf, dessen Plan den Job angelegt hat (über `plan_tasks.job_id`). */
function plannedByColumn(): SQL {
  return sql`(select p.coordinator_job_id from ${planTasks} t inner join ${plans} p on p.id = t.plan_id where t.job_id = ${jobs.id} limit 1)`;
}

const JobIdList = z.array(z.uuid());

function toReply(value: unknown): JobReply | null {
  const row = LatestReplyRow.parse(value ?? null);
  return row === null ? null : { messageId: row.id, body: row.body, createdAt: toIso(new Date(row.createdAt)) };
}

/** Die Message-Projektion des Jobs für die Anzeige (FR-JOB-11). */
export function toJob(row: {
  job: JobRow;
  hostName: string | null;
  runnerOwnerName: string | null;
  createdByName: string | null;
  latestReply?: unknown;
  changeSetStatus?: ChangeSetStatus | null;
  dependsOnJobIds?: unknown;
  plannedByJobId?: unknown;
}): Job {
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
    model: job.model,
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
    waitingForLogin: job.status === "queued" ? (job.waitingForLogin ?? null) : null,
    usageLimitUntil: job.usageLimitUntil === null ? null : toIso(job.usageLimitUntil),
    error: job.error,
    threadRootMessageId: job.threadRootMessageId,
    branch: job.branch,
    attempt: job.attempt,
    retryOfJobId: job.retryOfJobId,
    requestedByJobId: job.requestedByJobId,
    coordinator: job.coordinator,
    activity: job.activity,
    latestReply: toReply(row.latestReply),
    changeSetStatus: row.changeSetStatus ?? null,
    dependsOnJobIds: JobIdList.parse(row.dependsOnJobIds ?? []),
    plannedByJobId: z.uuid().nullable().parse(row.plannedByJobId ?? null),
    reviewsJobId: job.reviewsJobId,
    usage:
      job.inputTokens === null || job.outputTokens === null
        ? null
        : { costUsd: job.costUsd, inputTokens: job.inputTokens, outputTokens: job.outputTokens, cacheTokens: job.cacheTokens ?? 0 },
    closedAt: job.closedAt === null ? null : toIso(job.closedAt),
    closeReason: job.closeReason,
    flowArchivedAt: job.flowArchivedAt === null ? null : toIso(job.flowArchivedAt),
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

/** Der Chat-Text eines Ergebnisses: Status plus je Repository der Stand (PR, Vergleich, keine Änderungen, Fehler). */
function resultText(number: number, status: JobStatus, error: string | undefined, repositories: readonly JobRepository[]): string {
  const lines = [statusText(number, status, error)];
  for (const repository of repositories) {
    lines.push(`- ${repository.alias}: ${repositoryText(repository)}`);
  }
  return lines.join("\n");
}

function repositoryText(repository: JobRepository): string {
  const parts: string[] = [];
  if (repository.pullRequestUrl !== null) {
    parts.push(`PR: ${repository.pullRequestUrl}`);
  } else if (repository.compareUrl !== null) {
    parts.push(`Vergleich: ${repository.compareUrl}`);
  }
  if (repository.error !== null) {
    parts.push(`Fehler: ${repository.error}`);
  }
  if (parts.length === 0) {
    parts.push(repository.commitCount === 0 ? "keine Änderungen" : `${String(repository.commitCount)} Commits, nicht gepusht`);
  }
  return parts.join(" · ");
}

/** Erste Zeile eines Textes, auf 120 Zeichen gekürzt (für Hinweise im Chat). */
function firstLineOf(text: string): string {
  const line = text.split("\n")[0]?.trim() ?? "";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}
