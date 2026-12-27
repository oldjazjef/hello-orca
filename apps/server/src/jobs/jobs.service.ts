import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  PlanStatus,
  type ChainDecisionRequest,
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
  JOB_PROMPT_TEXT_MAX,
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
  isActiveJobStatus,
  type JobStatusMessage,
  type JobStatus,
  LOGIN_PROVIDER_LABELS,
  type LoginProvider,
  type RepositorySpec,
} from "@orca/protocol";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, like, lte, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { KnowledgeProactivityService } from "../knowledge/knowledge-proactivity.service.js";
import { KnowledgeService } from "../knowledge/knowledge.service.js";
import { ReferencesService } from "../files/references.service.js";
import { HarnessService } from "../harness/harness.service.js";
import { AgentToolsService } from "../agent-tools/agent-tools.service.js";
import { AuditService } from "../audit/audit.service.js";
import { changeSetViewOf, loadChangeSetContext } from "../change-sets/change-set-loader.js";
import { pullRequestNumber } from "../change-sets/change-set-rules.js";
import { pendingDecisionColumn, toPendingDecision } from "../change-sets/pending-decision.js";
import type { MentionTarget } from "../chat/mentions.service.js";
import { ChatService } from "../chat/chat.service.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { requireProject } from "../common/project-lookup.js";
import { formatUtcClock, toIso } from "../common/time.js";
import { ContextMentionsService } from "../messages/context-mentions.service.js";
import { teamPromptText } from "../teams/team-views.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { ModelProvidersService } from "../providers/model-providers.service.js";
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
  projectSchedules,
  projectAgents,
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
import { handoverText } from "./handover.js";
import { activityOf } from "./job-activity.js";
import { addedToTaskNote, approvalInstruction, CONTINUABLE_STATUSES, continuationInstruction, continuationRootText, giveUpText, instructionWithReply, isApprovalText, recoveryDecision, recoveryFailedText, recoveryInstruction, recoveryRootText, recoveryTeamPrompt, threadReplyInstruction, threadReplyRootText, threadReplyTeamPrompt, BLOCKED_ERROR_PREFIX } from "./job-recovery.js";
import { mayManageJob } from "./job-permissions.js";
import { allTasksSettled, type ReportedTask, reportBackInstruction, reportBackRootText, taskTitle } from "./report-back.js";
import { type ReviewFacts, reviewFailedText, reviewInstruction, reviewRootText, reviewTeamPrompt } from "../change-sets/change-set-review.js";
import { JobScheduler, waitsForSlot } from "./job-scheduler.js";
import { chainMembers, chainRootOf } from "./chain-guard.js";
import { capabilityLabel, usageLimitReason } from "./scheduling.js";
import { coordinatorAgentOf, mayChangePlan, type ResolvedTarget, resolveTarget, teamOverviews } from "../plans/coordinator.js";
import { loadProjectStatus, projectStatusText } from "../plans/project-status.js";
import { PlanProgressService, planMessageIds } from "../plans/plan-progress.service.js";

const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];
/** Change sets that still have something to do; the sidebar shows such jobs regardless of age. */
const UNRESOLVED_CHANGE_SET_STATUSES: readonly ChangeSetStatus[] = ["open", "approved", "merging", "partially_merged", "conflict", "failed"];
/** The "Runs" sidebar returns at most this many jobs. */
const SIDEBAR_JOB_LIMIT = 200;
const RUNNER_BOUND_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];
/** Message from older hosts that report a usage limit only in the error text (without `usageLimit`). */
const USAGE_LIMIT_ERROR = /^(?:Usage limit reached|Nutzungslimit erreicht)/i;
/** Surcharge on the reported reset time so that the job does not start exactly on the second. */
const USAGE_LIMIT_GRACE_MS = 60_000;
/**
 * Statuses in which the time limit applies (FR-JOB-09): the job is at the host and has no result yet. The time limit
 * counts from the assignment, minus the time the job waited for humans (questions, reviews): a review that takes the
 * human an afternoon must not make the job fail.
 */
const WATCHED_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];
/** How many blocks backwards are searched for the last text when the host reports no summary. */
const TEXT_LOOKBACK_ROWS = 50;

export interface NewJobFromMention {
  readonly projectId: string;
  readonly message: ChatMessageRow;
  readonly target: MentionTarget;
  readonly createdByUserId: string;
  /** Task text; without a value the message's text (with attached files, supplemented by their paths). */
  readonly instruction?: string | undefined;
}

/** A follow-up task from a thread reply that mentions a team or an agent. */
export interface NewFollowUp {
  readonly projectId: string;
  /** Root of the thread in which the reply is (the thread root of the original job). */
  readonly threadRootId: string;
  readonly message: ChatMessageRow;
  readonly target: MentionTarget;
  readonly createdByUserId: string;
  /** Task text; without a value the message's text. */
  readonly instruction?: string | undefined;
}

/** Everything a new job needs; the root message is already stored (`insertJob`). */
export interface NewJobSpec {
  readonly projectId: string;
  readonly agent: ProjectAgentRow;
  readonly team: ProjectTeamRow;
  readonly instruction: string;
  readonly repositoryAliases: readonly string[];
  readonly createdByUserId: string | null;
  readonly threadRoot: ChatMessageRow;
  /** Team prompt; without a value the team's prompt. */
  readonly teamPrompt?: string | undefined;
  readonly coordinator?: boolean | undefined;
  readonly requestedByJobId?: string | undefined;
  readonly requestDepth?: number | undefined;
  /** Predecessor jobs that must succeed (FR-JOB-12). */
  readonly dependsOn?: readonly string[] | undefined;
  /**
   * Branch the job publishes to; without a value its own (`orca/job-<n>`). Jobs with the same branch share
   * a pull request (plan, dependent task, follow-up task).
   */
  readonly branch?: string | undefined;
  /** Failure analysis of the coordinator: the failed job the run takes care of. */
  readonly recoversJobId?: string | undefined;
  /** Approval by the coordinator: the job whose change set the run assesses. */
  readonly reviewsJobId?: string | undefined;
  /** Follow-up task: the job whose session this one continues (plugin "Resume session"). */
  readonly continuesJobId?: string | undefined;
  /**
   * Loop protection: the job whose automatic chain this job joins. Without a value the chain of `requestedByJobId`,
   * `recoversJobId` or `reviewsJobId`; `null` = a human started the job, it begins a chain of its own.
   */
  readonly chainFromJobId?: string | null | undefined;
  /** Recurring job: the schedule that started it. */
  readonly scheduleId?: string | undefined;
}

/** An approval run of the coordinator for a job's change set (`startChangeSetReview`). */
export interface NewChangeSetReview {
  /** The job whose change set is assessed. */
  readonly jobId: string;
  readonly facts: ReviewFacts;
  /** The human mentioned in the main chat (the job's creator); `undefined` without a mention. */
  readonly mention?: { readonly id: string; readonly handle: string } | undefined;
}

/** What may change on a new attempt (`createRetry`). */
export interface RetryOptions {
  /** Who owns the new job (creator). */
  readonly createdByUserId: string | null;
  /** Adjusted task; without a value the original. */
  readonly instruction?: string | undefined;
  /** Other agent or team; without a value the same agent. */
  readonly target?: ResolvedTarget | undefined;
  /** The coordinator run that started the attempt. */
  readonly requestedByJobId?: string | undefined;
  /** hello-orca restarts by itself: the attempt stays in the chain of this job (loop protection). */
  readonly chainFromJobId?: string | undefined;
}

/** The job row with the host and the owner of the runner (if still assigned). */
interface JobAccessRow {
  readonly job: JobRow;
  readonly hostId: string | null;
  readonly runnerOwnerId: string | null;
}

/**
 * Jobs (FR-JOB-01..04, 06, 07, 08, 09, 10, 11, MERGE-01/02): creation from chat messages, output and result
 * from the host, cancellation, retry, time limit and display. The assignment itself is done by the `JobScheduler`;
 * this service triggers it and records the status transitions.
 */
/** How many continuations deep a reply in a thread looks for the latest job of a work. */
const MAX_CONTINUATION_DEPTH = 50;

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
    private readonly references: ReferencesService,
    private readonly providers: ModelProvidersService,
    private readonly knowledge: KnowledgeService,
    private readonly proactivity: KnowledgeProactivityService,
    private readonly contextMentions: ContextMentionsService,
  ) {}

  /**
   * Creates the job for a main channel message (FR-CHAT-03). For a team, the team's first agent is the
   * target agent. The message becomes the root of the job thread. `undefined` if the team has no agent.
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
   * Follow-up task (mention of an agent or team in a job's thread): a sub-task of the thread's work. Its root is a
   * message in the same thread, so the work continues there. For an ordinary job it continues the job's branch, so its
   * result ends up in the same pull request; in a coordinator's thread it starts on its own branch. `undefined` if the
   * thread belongs to no job, the mention names the coordinator or the team has no agent.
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
    if (origin === undefined) {
      return undefined;
    }
    const text = input.instruction ?? input.message.body;
    // The root names the agent already; the mention at the start of the request would repeat it.
    const headline = firstLineOf(text).replace(/^@[a-z0-9-]+[,:]?\s+/i, "");
    const sameBranch = !origin.coordinator;
    const root = await this.chat.insert(tx, {
      projectId: input.projectId,
      threadId: origin.threadRootMessageId,
      kind: "system",
      body: sameBranch ? `Follow-up task to #${String(origin.number)} for @${agent.handle} (same branch "${origin.branch}"): ${headline}` : `Task for @${agent.handle}: ${headline}`,
    });
    const aliases = origin.repositoryAliases.length > 0 ? origin.repositoryAliases : await this.repositoryAliasesFor(tx, input.projectId, agent);
    const job = await this.insertJob(tx, {
      projectId: input.projectId,
      agent,
      team: input.target.team,
      instruction: sameBranch
        ? `${text}\n\n(Follow-up task to job #${String(origin.number)}: "${firstLineOf(origin.instruction)}". Your branch contains its state; your result ends up in the same pull request.)`
        : text,
      repositoryAliases: aliases,
      createdByUserId: input.createdByUserId,
      threadRoot: root,
      ...(sameBranch ? { branch: origin.branch, continuesJobId: origin.id } : {}),
    });
    return { job, notes: [root] };
  }

  /**
   * Creates a job with number, branch and prompt (shared place for chat, `request_job`, plans and the coordinator).
   * The root message is already stored; it gets the job as `jobId`. Dependencies (FR-JOB-12) are checked beforehand:
   * `dependsOn` names jobs of the same project. Runs in the caller's transaction.
   */
  async insertJob(tx: Transaction, spec: NewJobSpec): Promise<JobRow> {
    const [counter] = await tx
      .update(projects)
      .set({ jobCounter: sql`${projects.jobCounter} + 1` })
      .where(eq(projects.id, spec.projectId))
      .returning({ jobCounter: projects.jobCounter });
    if (counter === undefined) {
      throw new NotFoundException("Project not found.");
    }
    const number = counter.jobCounter;
    const chainFrom = spec.chainFromJobId === undefined ? (spec.requestedByJobId ?? spec.recoversJobId ?? spec.reviewsJobId ?? null) : spec.chainFromJobId;
    const [job] = await tx
      .insert(jobs)
      .values({
        projectId: spec.projectId,
        number,
        chainRootJobId: await chainRootOf(tx, chainFrom),
        agentId: spec.agent.id,
        teamId: spec.team.id,
        agentHandle: spec.agent.handle,
        agentName: spec.agent.name,
        teamName: spec.team.name,
        capability: spec.agent.capability,
        permissionMode: spec.agent.permissionMode,
        allowedCommands: spec.agent.allowedCommands,
        model: spec.agent.model,
        effort: spec.agent.effort,
        providerId: spec.agent.providerId,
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
        scheduleId: spec.scheduleId ?? null,
      })
      .returning();
    if (job === undefined) {
      throw new Error("Job not created.");
    }
    await tx.update(chatMessages).set({ jobId: job.id }).where(eq(chatMessages.id, spec.threadRoot.id));
    if (spec.dependsOn !== undefined && spec.dependsOn.length > 0) {
      await tx.insert(jobDependencies).values(spec.dependsOn.map((dependsOnJobId) => ({ jobId: job.id, dependsOnJobId })));
    }
    return job;
  }

  /** Repositories of an agent; without its own list all repositories of the project. */
  async repositoryAliasesFor(tx: Database | Transaction, projectId: string, agent: Pick<ProjectAgentRow, "repositoryAliases">): Promise<string[]> {
    if (agent.repositoryAliases.length > 0) {
      return agent.repositoryAliases;
    }
    const rows = await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, projectId));
    return rows.map((row) => row.alias);
  }

  /**
   * Redistribute a waiting job (FR-KOOR-04): the job goes to another team or agent. Only
   * jobs in the queue, not coordinator jobs. Owners, admins and the job's creator are authorized.
   */
  async retarget(membership: WorkspaceMembership, projectId: string, jobId: string, handle: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayChangePlan(membership, row.job.createdByUserId)) {
      throw new ForbiddenException("Only owners, admins or the job's creator can assign it to another agent.");
    }
    if (row.job.coordinator) {
      throw new ConflictException("The coordinator run cannot be redistributed.");
    }
    if (row.job.status !== "queued") {
      throw new ConflictException("Only waiting jobs can be assigned to another agent.");
    }
    const target = await resolveTarget(this.db, projectId, handle);
    if (target === undefined) {
      throw new BadRequestException(`No team or agent with the handle @${handle} in the project.`);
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
          effort: target.agent.effort,
          providerId: target.agent.providerId,
          teamPrompt: teamPromptText(target.team),
          agentPrompt: target.agent.rolePrompt,
          repositoryAliases: aliases,
        })
        .where(and(eq(jobs.id, jobId), eq(jobs.status, "queued")))
        .returning({ id: jobs.id });
      if (rows.length === 0) {
        throw new ConflictException("The job has changed in the meantime; please reload.");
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
        body: `Job #${String(row.job.number)} was assigned to @${target.agent.handle}.`,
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
   * Archives a flow in the "Jobs" tab or brings it back (display only): sets `flow_archived_at` of the jobs.
   * Status, branches and change sets stay untouched; any member may do this because it only affects the view.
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
      throw new NotFoundException("None of these jobs belong to the project.");
    }
    for (const row of updated) {
      await this.announce(projectId, row.id);
    }
    const rows = await this.selectViews(and(eq(jobs.projectId, projectId), inArray(jobs.id, updated.map((row) => row.id))));
    return { jobs: rows.map(toJob) };
  }

  /**
   * Jobs of the workspace for the "Runs" sidebar, across projects: all open jobs, finished ones of the last
   * days, and older ones whose change set is still open. Per job number only the newest attempt; archived projects are missing.
   * Newest first, with each job's pull requests.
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

  /** A job with runner, host and owner (FR-JOB-11); `undefined` if it does not exist. */
  async view(jobId: string): Promise<Job | undefined> {
    const [row] = await this.selectViews(eq(jobs.id, jobId)).limit(1);
    return row === undefined ? undefined : toJob(row);
  }

  /** Like `view`, but only for jobs of the given project in the workspace (otherwise 404), with change set (FR-MERGE-02). */
  async get(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<JobDetail> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const [row] = await this.selectViews(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId))).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Job not found.");
    }
    const context = await loadChangeSetContext(this.db, jobId);
    return {
      ...toJob(row),
      repositories: await this.repositoriesOf(jobId),
      summaryLength: row.job.summary === null ? null : row.job.summary.length,
      changeSet: context === undefined ? null : changeSetViewOf(context, membership),
    };
  }

  /** Output of a job from `afterSeq` (FR-JOB-06), cursor pagination over `seq` (FR-SRV-09). */
  async output(workspaceId: string, projectId: string, jobId: string, query: JobOutputQuery): Promise<JobOutputPage> {
    await requireProject(this.db, workspaceId, projectId);
    const [job] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId)))
      .limit(1);
    if (job === undefined) {
      throw new NotFoundException("Job not found.");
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

  /** Cancellation (FR-JOB-08): creator, runner owner, workspace owners and admins. The host gets `cancelJob`. */
  async cancel(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayAct(membership, row)) {
      throw new ForbiddenException("Only the creator, the runner's owner or an admin can cancel this job.");
    }
    if (!ACTIVE_JOB_STATUSES.includes(row.job.status)) {
      throw new ConflictException("The job is already finished.");
    }
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(jobs)
        .set({ status: "cancelled", finishedAt: now })
        .where(and(eq(jobs.id, jobId), inArray(jobs.status, ACTIVE_JOB_STATUSES)))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        throw new ConflictException("The job has changed in the meantime; please reload.");
      }
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "job.cancelled",
        target: { jobId, projectId, number: row.job.number },
      });
    });
    await this.agents.closeOpenQuestions(jobId, "The job was cancelled.");
    if (row.hostId !== null && row.job.runnerId !== null) {
      await this.pubsub.publish({ type: "hostCancelJob", hostId: row.hostId, jobId });
    }
    await this.chat.post({
      projectId,
      threadId: row.job.threadRootMessageId,
      kind: "job_status",
      body: `Job #${String(row.job.number)} was cancelled.`,
      jobId,
    });
    await this.announce(projectId, jobId);
    await this.planProgress.jobFinished(jobId);
    await this.reportBack(jobId);
    await this.scheduler.schedule(projectId);
    return this.requireView(jobId);
  }

  /**
   * Loop protection: a human decides about a chain held at its limit. `continue` gives the chain the limits once more
   * (the held jobs start); `stop` cancels all waiting jobs of the chain. Allowed for those who may cancel the held job.
   */
  async decideChain(membership: WorkspaceMembership, projectId: string, jobId: string, action: ChainDecisionRequest["action"]): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayAct(membership, row)) {
      throw new ForbiddenException("Only the creator, the runner's owner or an admin can decide about this chain.");
    }
    if (row.job.status !== "queued" || row.job.chainHeldAt === null) {
      throw new ConflictException("The job is not waiting for the loop protection.");
    }
    const rootId = row.job.chainRootJobId ?? row.job.id;
    const now = new Date();
    const stopped = await this.db.transaction(async (tx): Promise<{ readonly root: number; readonly cancelled: readonly JobRow[] }> => {
      const [root] = await tx.update(jobs).set({ chainExtensions: sql`${jobs.chainExtensions} + 1` }).where(and(eq(jobs.id, rootId), eq(jobs.projectId, projectId))).returning({ number: jobs.number });
      if (action === "continue") {
        await tx.update(jobs).set({ chainHeldAt: null, queueReason: null }).where(and(chainMembers(rootId), eq(jobs.status, "queued")));
        return { root: root?.number ?? row.job.number, cancelled: [] };
      }
      const cancelled = await tx
        .update(jobs)
        .set({ status: "cancelled", finishedAt: now, queueReason: null, chainHeldAt: null, error: "Stopped by the loop protection." })
        .where(and(chainMembers(rootId), eq(jobs.status, "queued")))
        .returning();
      for (const job of cancelled) {
        await this.audit.record(tx, {
          workspaceId: membership.workspaceId,
          actorUserId: membership.userId,
          action: "job.cancelled",
          target: { jobId: job.id, projectId, number: job.number },
        });
      }
      return { root: root?.number ?? row.job.number, cancelled };
    });
    const body =
      action === "continue"
        ? `Loop protection: the chain of #${String(stopped.root)} continues; its limits apply once more.`
        : `Loop protection: the chain of #${String(stopped.root)} was stopped; ${String(stopped.cancelled.length)} waiting job${stopped.cancelled.length === 1 ? "" : "s"} cancelled.`;
    await this.chat.post({ projectId, threadId: row.job.threadRootMessageId, kind: "system", body });
    for (const job of stopped.cancelled) {
      await this.chat.post({ projectId, threadId: job.threadRootMessageId, kind: "job_status", body: `Job #${String(job.number)} was cancelled (chain stopped by the loop protection).`, jobId: job.id });
      await this.announce(projectId, job.id);
      await this.planProgress.jobFinished(job.id);
    }
    await this.announce(projectId, row.job.id);
    await this.scheduler.schedule(projectId);
    return this.requireView(jobId);
  }

  /**
   * Closes a job on the coordinator's behalf (`close_job`, `close_plan`), in its transaction: the work is
   * done, replaced or no longer needed. If the job is still running or waiting, it is cancelled; what then has to be done outside
   * the database (host, open questions, plan, scheduler) is handled by `afterCoordinatorClose`. The reason is
   * in the job's thread.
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
      throw new ConflictException(`Job #${String(row.number)} has changed in the meantime.`);
    }
    const what = cancelled ? "cancelled and closed" : "closed";
    const note = await this.chat.insert(tx, {
      projectId: row.projectId,
      threadId: row.threadRootMessageId,
      kind: "system",
      body: `Job #${String(row.number)} was ${what} by the coordinator (#${String(input.coordinatorNumber)}): ${input.reason}`,
      jobId: row.id,
    });
    return { cancelled, note };
  }

  /** Consequences of `closeForCoordinator` after the transaction for the cancelled jobs: host, open questions, plan, scheduler. */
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
      await this.agents.closeOpenQuestions(row.id, "The job was closed by the coordinator.");
      if (row.hostId !== null && row.runnerId !== null) {
        await this.pubsub.publish({ type: "hostCancelJob", hostId: row.hostId, jobId: row.id });
      }
      await this.planProgress.jobFinished(row.id);
    }
    await this.scheduler.schedule(projectId);
  }

  /**
   * Retry (FR-JOB-10) for failed or cancelled jobs. The new job takes over agent, task,
   * repositories and limits, gets a new number and branch and refers to the original job.
   * Thread decision: the thread root is unique per job. In the old thread there is a note, the new job
   * gets its own system message in the main channel as root. The same roles are authorized as for cancellation.
   */
  async retry(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayAct(membership, row)) {
      throw new ForbiddenException("Only the creator, the runner's owner or an admin can restart this job.");
    }
    const origin = row.job;
    if (origin.status !== "failed" && origin.status !== "cancelled") {
      throw new ConflictException("Only failed or cancelled jobs can be restarted.");
    }
    if (origin.coordinator) {
      throw new ConflictException("A coordinator run is not restarted; please post the task in the chat again.");
    }
    const created = await this.db.transaction((tx) => this.createRetry(tx, origin, { createdByUserId: membership.userId }));
    await this.chat.announce(created.notes);
    await this.chat.announceUpdated(created.updatedMessageIds.map((id) => ({ id, projectId })));
    await this.announce(projectId, created.job.id);
    await this.scheduler.schedule(projectId);
    return this.requireView(created.job.id);
  }

  /**
   * Creates the new attempt of a failed or cancelled job (a human via "Try again" or the
   * coordinator via `retry_job`). It takes over branch, limits and repositories; agent and task may change.
   * Whoever waits for the old job (dependencies, plan subtask) then waits for the new one: that way the other
   * jobs continue as soon as the new attempt succeeds. A plan already reported as failed runs again.
   */
  async createRetry(tx: Transaction, origin: JobRow, options: RetryOptions): Promise<{ job: JobRow; notes: ChatMessageRow[]; updatedMessageIds: string[] }> {
    const projectId = origin.projectId;
    // The new attempt keeps the number; only the attempt counts up (lock on the project against duplicate attempts).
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
    const details = [options.instruction === undefined ? undefined : "adjusted task", agent === undefined ? undefined : `to @${agentHandle}`].filter((part): part is string => part !== undefined);
    // The new attempt runs as a sub-task in the thread of the old one's work.
    const root = await this.chat.insert(tx, {
      projectId,
      threadId: origin.threadRootMessageId,
      kind: "system",
      body: `New attempt started: #${String(number)}, attempt ${String(attempt)}${details.length === 0 ? "" : ` (${details.join(", ")})`}.`,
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
        effort: agent === undefined ? origin.effort : agent.effort,
        providerId: agent === undefined ? origin.providerId : agent.providerId,
        teamPrompt: team === undefined ? origin.teamPrompt : teamPromptText(team),
        agentPrompt: agent?.rolePrompt ?? origin.agentPrompt,
        instruction: options.instruction ?? origin.instruction,
        repositoryAliases: origin.repositoryAliases,
        createdByUserId: options.createdByUserId,
        threadRootMessageId: root.id,
        // Same branch: what the first attempt has already published stays in the same pull request.
        branch: origin.branch,
        existingBranch: origin.existingBranch,
        timeoutMs: origin.timeoutMs,
        maxTurns: origin.maxTurns,
        retryOfJobId: origin.id,
        continuesJobId: origin.id,
        // A retry by the coordinator or by hello-orca itself stays in the chain (loop protection); one by a human starts a new chain.
        chainRootJobId: await chainRootOf(tx, options.requestedByJobId ?? options.chainFromJobId ?? null),
        requestedByJobId: options.requestedByJobId ?? origin.requestedByJobId,
        requestDepth: origin.requestDepth,
      })
      .returning();
    if (job === undefined) {
      throw new Error("Job not created.");
    }
    await tx.update(chatMessages).set({ jobId: job.id }).where(eq(chatMessages.id, root.id));
    // Predecessors of the old job also apply to the new one; whoever waited for the old one now waits for the new one.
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
    return { job, notes: [root], updatedMessageIds };
  }

  /** Restarts a job that failed with a clearly temporary error, unless someone else already did. */
  private async restartAfterTemporaryError(jobId: string): Promise<void> {
    const created = await this.db.transaction(async (tx) => {
      // "no key update" (here and for the other job locks): a plain "update" lock would also block transactions that only
      // refer to this job by foreign key (e.g. a reply that continues it) and deadlock with them on the job counter.
      const [origin] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for("no key update");
      const [newer] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.retryOfJobId, jobId)).limit(1);
      return origin?.status !== "failed" || newer !== undefined ? undefined : this.createRetry(tx, origin, { createdByUserId: origin.createdByUserId, chainFromJobId: origin.id });
    });
    if (created === undefined) {
      return;
    }
    await this.chat.announce(created.notes);
    await this.chat.announceUpdated(created.updatedMessageIds.map((id) => ({ id, projectId: created.job.projectId })));
    await this.announce(created.job.projectId, created.job.id);
    await this.scheduler.schedule(created.job.projectId);
  }

  /**
   * Error handling by the coordinator: if a job fails that a running plan or other jobs
   * are waiting for, a coordinator run "failure analysis" (`recoversJobId`) starts here. It sees error, last output and
   * task and restarts the job via `retry_job`. A clearly temporary error is restarted once without a run. After `RECOVERY_MAX_ATTEMPTS` new attempts hello-orca asks a
   * human in the main chat. Runs before the plan is assessed so that the plan does not end as
   * failed during the analysis. Errors here must not prevent the job's result; they go to the log.
   */
  async startRecovery(jobId: string): Promise<void> {
    try {
      await this.tryStartRecovery(jobId);
    } catch (error: unknown) {
      this.logger.error(`Failure analysis for job ${jobId} not started: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async tryStartRecovery(jobId: string): Promise<void> {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (job?.status !== "failed") {
      return;
    }
    if (job.coordinator) {
      // The failure analysis itself failed: no further run, a human has to step in.
      if (job.reviewsJobId !== null) {
        const [reviewed] = await this.db.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, job.reviewsJobId)).limit(1);
        if (reviewed !== undefined) {
          await this.chat.post({ projectId: job.projectId, threadId: job.threadRootMessageId, kind: "system", body: reviewFailedText(job.number, reviewed.number), jobId: job.reviewsJobId });
        }
      }
      if (job.recoversJobId !== null) {
        const [failed] = await this.db.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, job.recoversJobId)).limit(1);
        if (failed !== undefined) {
          await this.chat.post({ projectId: job.projectId, threadId: job.threadRootMessageId, kind: "system", body: recoveryFailedText(job.number, failed.number) });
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
    // How often the task has already been retried: attempt 1 is the first run.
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
      await this.chat.post({ projectId: job.projectId, threadId: job.threadRootMessageId, kind: "system", body: giveUpText(facts) });
      return;
    }
    if (decision === "restart") {
      await this.restartAfterTemporaryError(job.id);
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
      // Against a double start (two replicas, result and time watchdog at the same time): the job is locked.
      const [locked] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, job.id)).for("no key update");
      const [again] = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.recoversJobId, job.id)).limit(1);
      if (locked === undefined || again !== undefined) {
        return undefined;
      }
      // A sub-task of the failed job's work: it runs in the same thread instead of starting a new entry in the main channel.
      const root = await this.chat.insert(tx, { projectId: job.projectId, threadId: job.threadRootMessageId, kind: "agent", authorAgentId: agent.id, body: recoveryRootText(facts) });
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
      return { recovery, notes: [root] };
    });
    if (created === undefined) {
      return;
    }
    await this.chat.announce(created.notes);
    await this.announce(job.projectId, created.recovery.id);
    await this.scheduler.schedule(job.projectId);
  }

  /**
   * Approval via the coordinator: if a finished change set needs a decision, a coordinator run
   * "approval" (`reviewsJobId`) starts here. It merges via `merge_change_set` if the project settings cover it, otherwise it asks
   * in the main chat. At most one open run per change set. `false` if no run was started (no
   * coordinator, one already open); the caller then reports itself in the chat.
   */
  async startChangeSetReview(input: NewChangeSetReview): Promise<boolean> {
    const created = await this.db.transaction(async (tx) => {
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, input.jobId)).for("no key update");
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
      // The approval check is a sub-task in the thread of the reviewed job's work.
      const root = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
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
      return { projectId: job.projectId, review, notes: [root] };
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
   * A human writes without a mention in the thread of a job that is currently not running (waiting, failed, done): the
   * message would otherwise go nowhere. The coordinator answers in the same thread and can resolve stalls itself
   * (`release_job`, `retry_job`). Its root is a system message in the thread; everything it writes ends up there.
   * `undefined` if the thread does not belong to a matching job or the job is running (the agent then reads along itself).
   */
  async createThreadReply(
    tx: Transaction,
    input: { readonly projectId: string; readonly threadRootId: string; readonly focusRootId: string; readonly message: ChatMessageRow; readonly createdByUserId: string },
  ): Promise<{ job: JobRow | undefined; notes: ChatMessageRow[] } | undefined> {
    const origin = await this.latestWorkJob(tx, input.projectId, input.focusRootId);
    if (origin === undefined) {
      return undefined;
    }
    if (RUNNER_BOUND_STATUSES.includes(origin.status)) {
      // The running agent is not told about new thread messages (it reads them only between its steps, if at all).
      // So that "how far are you?" does not stay unanswered, hello-orca answers right away with the job's state as plain
      // text, without starting a job. A running coordinator run reads along itself.
      if (origin.coordinator || (await this.recentlyToldState(tx, input.threadRootId, origin.id))) {
        return undefined;
      }
      const output = await this.lastTextOutputIn(tx, origin.id);
      const note = await this.chat.insert(tx, {
        projectId: input.projectId,
        threadId: input.threadRootId,
        kind: "job_status",
        body: runningStateText(origin, output, new Date()),
        jobId: origin.id,
      });
      return { job: undefined, notes: [note] };
    }
    // A finished job (or a finished coordinator run, whatever its state) continues: the reply is the next instruction.
    // Exception: "yes" to an open change set is an approval. The agent cannot merge, the coordinator can.
    const approves = !origin.coordinator && isApprovalText(input.message.body) && (await this.hasOpenChangeSet(tx, origin.id));
    if (!approves && (origin.coordinator ? !isActiveJobStatus(origin.status) : CONTINUABLE_STATUSES.includes(origin.status))) {
      const continuation = await this.createContinuation(tx, origin, input);
      if (continuation !== undefined) {
        return continuation;
      }
    }
    if (origin.coordinator) {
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
    // A waiting job never sees its thread. So that a hint does not get lost, it becomes part of the task; the status in the
    // condition keeps it out of a job the scheduler has assigned in the meantime.
    const added =
      !approves && origin.status === "queued"
        ? await tx
            .update(jobs)
            .set({ instruction: instructionWithReply(origin.instruction, input.message.body) })
            .where(and(eq(jobs.id, origin.id), eq(jobs.status, "queued")))
            .returning({ id: jobs.id })
        : [];
    const recent = await this.recentThreadMessages(tx, input.threadRootId, input.message.id);
    const root = await this.chat.insert(tx, { projectId: input.projectId, threadId: input.threadRootId, kind: "system", body: threadReplyRootText(origin.number) });
    const repositories = (await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, input.projectId)).orderBy(asc(projectRepositories.alias))).map((row) => row.alias);
    const job = await this.insertJob(tx, {
      projectId: input.projectId,
      agent,
      team,
      instruction: `${approves ? `${approvalInstruction(origin.number)}\n\n` : ""}${added.length > 0 ? `${addedToTaskNote(origin.number)}\n\n` : ""}${threadReplyInstruction(input.message.body, {
        number: origin.number,
        attempt: origin.attempt,
        agentHandle: origin.agentHandle,
        status: origin.status,
        queueReason: origin.queueReason,
        error: origin.error,
        instruction: origin.instruction,
        predecessors,
        recentMessages: recent,
      })}`,
      repositoryAliases: repositories,
      createdByUserId: input.createdByUserId,
      threadRoot: root,
      teamPrompt: threadReplyTeamPrompt(await teamOverviews(tx, input.projectId)),
      coordinator: true,
    });
    return { job, notes: [root] };
  }

  /**
   * Continuation: a human replies in the thread of a finished job. The same agent picks the work up again in the same
   * thread (root is a system message there), on the same branch and with the same prompts; with the plugin "Resume
   * session" it continues the CLI session. `undefined` if the agent or its team no longer exists.
   */
  private async createContinuation(
    tx: Transaction,
    origin: JobRow,
    input: { readonly projectId: string; readonly threadRootId: string; readonly message: ChatMessageRow; readonly createdByUserId: string },
  ): Promise<{ job: JobRow; notes: ChatMessageRow[] } | undefined> {
    if (origin.agentId === null || origin.teamId === null) {
      return undefined;
    }
    const [agent] = await tx.select().from(projectAgents).where(and(eq(projectAgents.id, origin.agentId), eq(projectAgents.projectId, input.projectId))).limit(1);
    const [team] = await tx.select().from(projectTeams).where(eq(projectTeams.id, origin.teamId)).limit(1);
    if (agent === undefined || team === undefined) {
      return undefined;
    }
    const recent = await this.recentThreadMessages(tx, input.threadRootId, input.message.id);
    // The number is only known after the insert; the root's text is set afterwards.
    const root = await this.chat.insert(tx, { projectId: input.projectId, threadId: input.threadRootId, kind: "system", body: continuationRootText(origin.number, origin.number, agent.handle) });
    const job = await this.insertJob(tx, {
      projectId: input.projectId,
      agent: { ...agent, rolePrompt: origin.agentPrompt },
      team,
      instruction: continuationInstruction(input.message.body, {
        number: origin.number,
        agentHandle: origin.agentHandle,
        coordinator: origin.coordinator,
        branch: origin.branch,
        instruction: origin.instruction,
        recentMessages: recent,
      }),
      repositoryAliases: origin.repositoryAliases,
      createdByUserId: input.createdByUserId,
      threadRoot: root,
      teamPrompt: origin.teamPrompt,
      coordinator: origin.coordinator,
      ...(origin.coordinator ? {} : { branch: origin.branch }),
      continuesJobId: origin.id,
    });
    const [updated] = await tx
      .update(chatMessages)
      .set({ body: continuationRootText(origin.number, job.number, agent.handle) })
      .where(eq(chatMessages.id, root.id))
      .returning();
    return { job, notes: [updated ?? root] };
  }

  /**
   * Report back: when a job ends that the coordinator placed with `request_job` (or the coordinator run itself, or one of
   * its continuations, ends), and every task of that coordinator run has ended, the coordinator continues in the same
   * thread with the results (`report-back.ts`). Happens once per coordinator run (`reportedBackAt`). Errors are only
   * logged: the job's own result is already stored.
   */
  async reportBack(jobId: string): Promise<void> {
    try {
      for (const parentId of await this.reportBackCandidates(jobId)) {
        const created = await this.db.transaction((tx) => this.createReportBack(tx, parentId));
        if (created !== undefined) {
          await this.chat.announce(created.notes);
          await this.announce(created.job.projectId, created.job.id);
        }
      }
    } catch (error: unknown) {
      this.logger.error(`Report back after job ${jobId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Coordinator runs that may now get their results: the run that placed the ended task (also through a new attempt or a
   * failure analysis of it), and for an ended coordinator run itself and the runs it continues.
   */
  private async reportBackCandidates(jobId: string): Promise<string[]> {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (job === undefined) {
      return [];
    }
    const candidates: string[] = [];
    if (job.coordinator && job.recoversJobId === null && job.reviewsJobId === null) {
      let current: JobRow | undefined = job;
      for (let depth = 0; current !== undefined && depth < 10; depth += 1) {
        candidates.push(current.id);
        if (current.continuesJobId === null) {
          break;
        }
        [current] = await this.db.select().from(jobs).where(eq(jobs.id, current.continuesJobId)).limit(1);
      }
    }
    // The task the ended job belongs to: a failure analysis belongs to the task it takes care of; every attempt to the first.
    let task: JobRow | undefined = job;
    if (job.recoversJobId !== null) {
      [task] = await this.db.select().from(jobs).where(eq(jobs.id, job.recoversJobId)).limit(1);
    }
    if (task !== undefined && !task.coordinator) {
      const [first] = await this.db
        .select({ requestedByJobId: jobs.requestedByJobId })
        .from(jobs)
        .where(and(eq(jobs.projectId, task.projectId), eq(jobs.number, task.number)))
        .orderBy(asc(jobs.attempt))
        .limit(1);
      if (first?.requestedByJobId !== null && first?.requestedByJobId !== undefined) {
        candidates.push(first.requestedByJobId);
      }
    }
    return [...new Set(candidates)];
  }

  /** Starts the coordinator's continuation with the results, if all its tasks have ended and it was not yet reported back. */
  private async createReportBack(tx: Transaction, parentId: string): Promise<{ job: JobRow; notes: ChatMessageRow[] } | undefined> {
    const [parent] = await tx.select().from(jobs).where(eq(jobs.id, parentId)).for("no key update");
    if (parent === undefined || !parent.coordinator || parent.reportedBackAt !== null || parent.recoversJobId !== null || parent.reviewsJobId !== null) {
      return undefined;
    }
    if (parent.status === "cancelled" || parent.chainHeldAt !== null) {
      return undefined;
    }
    const placed = await tx.select().from(jobs).where(and(eq(jobs.requestedByJobId, parent.id), isNull(jobs.retryOfJobId))).orderBy(asc(jobs.number));
    if (placed.length === 0) {
      return undefined;
    }
    const tasks: ReportedTask[] = [];
    for (const first of placed) {
      const [latest] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.projectId, parent.projectId), eq(jobs.number, first.number)))
        .orderBy(desc(jobs.attempt))
        .limit(1);
      const task = latest ?? first;
      const attempts = await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.projectId, parent.projectId), eq(jobs.number, first.number)));
      const [recovery] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(inArray(jobs.recoversJobId, attempts.map((row) => row.id)), inArray(jobs.status, ACTIVE_JOB_STATUSES)))
        .limit(1);
      tasks.push({
        number: task.number,
        agentHandle: task.agentHandle,
        status: task.status,
        title: taskTitle(task.instruction),
        result: task.summary ?? (await this.lastTextOutputIn(tx, task.id)) ?? null,
        error: task.error,
        recovering: recovery !== undefined,
      });
    }
    // The coordinator itself must have ended too (it may still be talking while quick tasks finish), and so must the
    // latest run of its conversation: a human may have continued it in the meantime.
    const latest = (await this.latestWorkJob(tx, parent.projectId, parent.threadRootMessageId)) ?? parent;
    if (!allTasksSettled(tasks) || isActiveJobStatus(parent.status) || isActiveJobStatus(latest.status)) {
      return undefined;
    }
    await tx.update(jobs).set({ reportedBackAt: new Date() }).where(eq(jobs.id, parent.id));
    if (latest.agentId === null || latest.teamId === null) {
      return undefined;
    }
    const [agent] = await tx.select().from(projectAgents).where(and(eq(projectAgents.id, latest.agentId), eq(projectAgents.projectId, parent.projectId))).limit(1);
    const [team] = await tx.select().from(projectTeams).where(eq(projectTeams.id, latest.teamId)).limit(1);
    if (agent === undefined || team === undefined) {
      return undefined;
    }
    // The thread the conversation runs in: the parent's root is either the work's root or a system message in it.
    const [rootMessage] = await tx.select({ id: chatMessages.id, threadId: chatMessages.threadId }).from(chatMessages).where(eq(chatMessages.id, parent.threadRootMessageId)).limit(1);
    const threadId = rootMessage?.threadId ?? parent.threadRootMessageId;
    const recent = await this.recentThreadMessages(tx, threadId, parent.threadRootMessageId);
    const root = await this.chat.insert(tx, { projectId: parent.projectId, threadId, kind: "system", body: reportBackRootText(tasks, latest.number, agent.handle) });
    const job = await this.insertJob(tx, {
      projectId: parent.projectId,
      agent: { ...agent, rolePrompt: latest.agentPrompt },
      team,
      instruction: reportBackInstruction({ number: parent.number, instruction: parent.instruction, tasks, recentMessages: recent }),
      repositoryAliases: latest.repositoryAliases,
      createdByUserId: parent.createdByUserId,
      threadRoot: root,
      teamPrompt: latest.teamPrompt,
      coordinator: true,
      continuesJobId: latest.id,
      chainFromJobId: parent.id,
    });
    const [updated] = await tx.update(chatMessages).set({ body: reportBackRootText(tasks, job.number, agent.handle) }).where(eq(chatMessages.id, root.id)).returning();
    return { job, notes: [updated ?? root] };
  }

  /**
   * The job a reply addresses: the job whose root the human replied to (the work's own job, or a sub-task in its thread),
   * or its latest continuation (a job continuing it, again a sub-task in the thread). Sub-tasks the coordinator started
   * and status replies of the coordinator do not count.
   */
  private async latestWorkJob(tx: Transaction, projectId: string, rootId: string): Promise<JobRow | undefined> {
    const [start] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.threadRootMessageId, rootId)))
      .limit(1);
    let current = start;
    for (let depth = 0; current !== undefined && depth < MAX_CONTINUATION_DEPTH; depth += 1) {
      const [next] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.projectId, projectId), eq(jobs.continuesJobId, current.id), eq(jobs.coordinator, current.coordinator)))
        .orderBy(desc(jobs.createdAt), desc(jobs.number))
        .limit(1);
      if (next === undefined) {
        break;
      }
      current = next;
    }
    return current;
  }

  private async hasOpenChangeSet(tx: Transaction, jobId: string): Promise<boolean> {
    const [open] = await tx.select({ id: changeSets.id }).from(changeSets).where(and(eq(changeSets.jobId, jobId), eq(changeSets.status, "open"))).limit(1);
    return open !== undefined;
  }

  /** Whether the thread got the running job's state within the last two minutes (several messages in a row get one answer). */
  private async recentlyToldState(tx: Transaction, threadRootId: string, jobId: string): Promise<boolean> {
    const [recent] = await tx
      .select({ id: chatMessages.id })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.threadId, threadRootId),
          eq(chatMessages.jobId, jobId),
          eq(chatMessages.kind, "job_status"),
          like(chatMessages.body, `%${RUNNING_STATE_MARKER}%`),
          sql`${chatMessages.createdAt} > now() - interval '2 minutes'`,
        ),
      )
      .limit(1);
    return recent !== undefined;
  }

  /** The thread's latest ten messages without the new one, oldest first ("author: text"). */
  private async recentThreadMessages(tx: Transaction, threadRootId: string, exceptId: string): Promise<string[]> {
    const recent = await tx
      .select({ kind: chatMessages.kind, body: chatMessages.body, author: users.displayName })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .where(and(eq(chatMessages.threadId, threadRootId), sql`${chatMessages.id} <> ${exceptId}`))
      .orderBy(desc(chatMessages.seq))
      .limit(10);
    return recent.reverse().map((row) => `${row.author ?? (row.kind === "agent" ? "Agent" : "System")}: ${row.body}`);
  }

  /**
   * Conflict job (FR-MERGE-05): the same agent works on the job's existing branch (`existingBranch`), merges the
   * base branches into it and resolves the conflicts. The job gets a new number and a thread; the roles as for
   * a retry are authorized. Only possible if the change set is in the `conflict` state.
   */
  async resolveConflicts(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<Job> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const row = await this.accessRow(projectId, jobId);
    if (!mayAct(membership, row)) {
      throw new ForbiddenException("Only the creator, the runner's owner or an admin can have the conflict resolved.");
    }
    const [changeSet] = await this.db.select({ status: changeSets.status }).from(changeSets).where(eq(changeSets.jobId, jobId)).limit(1);
    if (changeSet?.status !== "conflict") {
      throw new ConflictException("Conflict resolution is only possible with a merge conflict.");
    }
    return this.startConflictJob(projectId, row.job, membership.userId, false);
  }

  /**
   * Auto-merge (project setting): on a merge conflict hello-orca starts a conflict job itself, without a click.
   * At most one attempt per chain: if the job itself is already a conflict job or one is already running for the branch,
   * nothing starts (`undefined`), so that an unresolved conflict does not trigger an endless loop. The conflict job runs in the
   * name of the creator of the original job.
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
    return this.startConflictJob(projectId, origin, origin.createdByUserId, true);
  }

  /** Creates the conflict job for `origin` (thread note, main channel, queue). */
  private async startConflictJob(projectId: string, origin: JobRow, createdByUserId: string | null, automatic: boolean): Promise<Job> {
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
        throw new NotFoundException("Project not found.");
      }
      const number = counter.jobCounter;
      // A sub-task in the thread of the conflicting job's work.
      const root = await this.chat.insert(tx, {
        projectId,
        threadId: origin.threadRootMessageId,
        kind: "system",
        body: `Job #${String(number)} (conflict resolution for #${String(origin.number)}).`,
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
          effort: origin.effort,
          providerId: origin.providerId,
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
          // Started by auto-merge: part of the origin's chain (loop protection); started by a human: a chain of its own.
          chainRootJobId: automatic ? await chainRootOf(tx, origin.id) : null,
        })
        .returning();
      if (job === undefined) {
        throw new Error("Job not created.");
      }
      await tx.update(chatMessages).set({ jobId: job.id }).where(eq(chatMessages.id, root.id));
      return { job, notes: [root] };
    });
    await this.chat.announce(created.notes);
    await this.announce(projectId, created.job.id);
    await this.scheduler.schedule(projectId);
    return this.requireView(created.job.id);
  }

  /** The `assignJob` message for a job assigned to the host; `undefined` if the job is not (or no longer) on this host. */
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
    // Branches of successful predecessors: the host merges them into this job's branch.
    const predecessors = await this.db
      .select({ branch: jobs.branch })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(and(eq(jobDependencies.jobId, row.job.id), eq(jobs.status, "succeeded")))
      .orderBy(asc(jobs.number));
    const baseBranches = predecessors.map((predecessor) => predecessor.branch);
    const harness = await this.harness.resolveForJob(row.job);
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
      prompt: {
        ...(await this.promptTexts(row.job, harness.memory ?? "")),
        ...(await this.statusFor(row.job)),
        ...(await this.handoverFor(row.job)),
      },
      limits: { timeoutMs: row.job.timeoutMs, maxTurns: row.job.maxTurns },
      capability: row.job.capability,
      permissions: { mode: row.job.permissionMode, allowedCommands: row.job.allowedCommands },
      ...(row.job.model === null ? {} : { model: row.job.model }),
      ...(row.job.effort === null ? {} : { effort: row.job.effort }),
      ...(await this.providerFor(row.job.providerId)),
      commitTrailer: jobCommitTrailer(row.job.number),
      ...(row.job.coordinator ? { coordinator: true } : {}),
      ...(await this.referencesFor(row.job.projectId)),
      ...(await this.knowledgeFor(row.job.projectId, row.job.instruction)),
      harness,
    };
  }

  /**
   * Team, agent and task texts of a job with a note on what their `@ref:`, `@board:`, `@file:` and `@job:` mentions point
   * to. The stored prompts stay as written; the project memory is only read for its mentions. A chat message brings its
   * own note, so only tasks from elsewhere (schedule, plan, another agent) get one here.
   */
  private async promptTexts(job: JobRow, memory: string): Promise<Pick<AssignJobMessage["prompt"], "team" | "agent" | "instruction">> {
    const view = (jobId: string): Promise<Job | undefined> => this.view(jobId);
    const role = await this.contextMentions.promptNote(job.projectId, [job.teamPrompt, job.agentPrompt, memory].join("\n"), view);
    const task = await this.contextMentions.promptNote(job.projectId, job.instruction, view);
    return { team: job.teamPrompt, agent: withNote(job.agentPrompt, role), instruction: withNote(job.instruction, task) };
  }

  /** The job's model provider with its key, if the agent runs on one instead of the host's login. */
  private async providerFor(providerId: string | null): Promise<Pick<AssignJobMessage, "provider">> {
    const provider = await this.providers.jobProvider(providerId);
    return provider === undefined ? {} : { provider };
  }

  /** The knowledge briefing (approved rules the project sees, chosen by the instruction); none if the project's proactivity is off. */
  private async knowledgeFor(projectId: string, instruction: string): Promise<Pick<AssignJobMessage, "knowledge">> {
    const [project] = await this.db.select({ workspaceId: projects.workspaceId }).from(projects).where(eq(projects.id, projectId)).limit(1);
    if (project === undefined) {
      return {};
    }
    const briefing = await this.knowledge.briefing(project.workspaceId, projectId, instruction);
    return briefing === undefined ? {} : { knowledge: briefing };
  }

  /** The project's references for the job prompt, if Files is on and there are any. */
  private async referencesFor(projectId: string): Promise<Pick<AssignJobMessage, "references">> {
    if (!(await this.harness.isEnabled(projectId, "scratchpad"))) {
      return {};
    }
    const references = await this.references.summaries(projectId);
    return references.length === 0 ? {} : { references };
  }

  /**
   * A coordinator run additionally gets the current project state (jobs, pull requests, change sets, plans) so that it
   * answers questions about the state from the data instead of guessing in the code. It is only built here so that it is
   * still correct after a wait in the queue.
   */
  private async statusFor(job: JobRow): Promise<Pick<AssignJobMessage["prompt"], "status">> {
    if (!job.coordinator) {
      return {};
    }
    const status = await loadProjectStatus(this.db, job.projectId, { excludeJobId: job.id });
    return { status: projectStatusText(status) };
  }

  /** For a job that continues another one: how the earlier run ended. */
  private async handoverFor(job: JobRow): Promise<Pick<AssignJobMessage["prompt"], "handover">> {
    if (job.continuesJobId === null) {
      return {};
    }
    const [origin] = await this.db.select().from(jobs).where(eq(jobs.id, job.continuesJobId)).limit(1);
    if (origin === undefined) {
      return {};
    }
    const result = origin.summary ?? (await this.lastTextOutput(origin.id)) ?? null;
    return { handover: handoverText({ number: origin.number, status: origin.status, result, error: origin.error, sameBranch: origin.branch === job.branch }) };
  }

  /** The `cancelJob` message for the host if the job is still on this host. */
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
   * Takes over a status report from the host (FR-JOB-07). Invalid transitions and messages about foreign jobs are
   * ignored; the transition is a conditional update so that a parallel cancellation is not overwritten.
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
    let next = nextStatus(row.job.status, message.status);
    if (next === undefined) {
      return;
    }
    const now = new Date();
    const terminal = isTerminal(next);
    const blocked = next === "succeeded" ? blockedError(row.job.blockedReason) : undefined;
    if (blocked !== undefined) {
      next = "failed";
    }
    const reportedError = blocked ?? message.error;
    const updated = await this.db
      .update(jobs)
      .set({
        status: next,
        ...(next === "running" ? { startedAt: now } : {}),
        ...(terminal ? { finishedAt: now, error: next === "failed" ? (reportedError ?? null) : null } : {}),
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
      body: statusText(row.job.number, next, reportedError),
      jobId: row.job.id,
    });
    await this.announce(row.job.projectId, row.job.id);
    if (next === "running" && !row.job.coordinator) {
      await this.knowledgeHintsAtStart(row.job);
    }
    if (terminal) {
      await this.startRecovery(row.job.id);
      await this.planProgress.jobFinished(row.job.id);
      await this.reportBack(row.job.id);
      await this.scheduler.schedule(row.job.projectId);
    }
  }

  /** "Related knowledge" card in the job's thread when it starts (proactivity `hints`, `ask`, `auto`). Never fails the status report. */
  private async knowledgeHintsAtStart(job: JobRow): Promise<void> {
    const [project] = await this.db.select({ workspaceId: projects.workspaceId }).from(projects).where(eq(projects.id, job.projectId)).limit(1);
    if (project !== undefined) {
      await this.proactivity.onJobStart(project.workspaceId, { projectId: job.projectId, threadRootMessageId: job.threadRootMessageId, instruction: job.instruction });
    }
  }

  /**
   * Takes over a job's live output (FR-JOB-06). Every block is a row with `seq`; an already known
   * `seq` (retry after a reconnect, FR-SRV-09) is ignored and not reported again.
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
    // What the job is currently working on: only store and report on a change, so that the card in the chat keeps up.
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
   * Final result from the host (FR-JOB-07, FR-MERGE-01/02): status, summary and change set are taken over; in the
   * thread appear the agent's summary and the state per repository. Results for cancelled or already
   * finished jobs have no effect. On a usage limit (FR-RUN-09) a system message follows.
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
    // An agent that reported itself blocked has not succeeded, whatever the CLI says.
    const blocked = message.status === "succeeded" ? blockedError(job.blockedReason) : undefined;
    const status = blocked === undefined ? message.status : "failed";
    const error = blocked ?? (message.status === "failed" ? (message.error ?? null) : null);
    const applied = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(jobs)
        .set({
          status,
          finishedAt: new Date(),
          error,
          summary: message.summary ?? null,
          ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
          ...(message.verify === undefined
            ? {}
            : {
                verifyOk: message.verify.ok,
                verifyRepairRounds: message.verify.repairRounds,
                verifyCommand: message.verify.command ?? null,
                verifyOutput: message.verify.output === "" ? null : message.verify.output,
              }),
          ...(message.usage === undefined
            ? {}
            : {
                costUsd: message.usage.costUsd,
                inputTokens: message.usage.inputTokens,
                outputTokens: message.usage.outputTokens,
                cacheTokens: message.usage.cacheTokens,
                cacheWriteTokens: message.usage.cacheWriteTokens,
                contextTokens: message.usage.contextTokens,
              }),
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
    await this.agents.closeOpenQuestions(job.id, "The job has ended.");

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
      body: resultText(job.number, status, error ?? undefined, repositories),
      jobId: job.id,
    });
    await this.announce(job.projectId, job.id);
    await this.startRecovery(job.id);
    await this.planProgress.jobFinished(job.id);
    await this.reportBack(job.id);
    await this.scheduler.schedule(job.projectId);
  }

  /**
   * The CLI was rejected on the host (login expired): the job does not fail but goes back into the queue with the same number.
   * The scheduler does not give it to any runner of this host as long as the login counts as expired there;
   * after the new sign-in (or on another host) it continues. A rejected login does not use up a repair
   * attempt of the coordinator. The main chat says once per host and provider who has to sign in where.
   */
  private async waitForLogin(hostId: string, job: JobRow, provider: LoginProvider): Promise<void> {
    const [host] = await this.db.select({ name: hosts.name, agentLogins: hosts.agentLogins }).from(hosts).where(eq(hosts.id, hostId)).limit(1);
    const hostName = host?.name ?? "unknown";
    const label = LOGIN_PROVIDER_LABELS[provider];
    const reason = `Waiting for sign-in: ${label} on host ${hostName}`;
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
      // The new run counts its output from 1 again; the old blocks would otherwise discard it as a retry.
      await tx.delete(jobOutput).where(eq(jobOutput.jobId, job.id));
      return true;
    });
    if (!requeued) {
      return;
    }
    // The host reports the status itself (usually before the result); otherwise it is noted as expired here.
    const logins = host?.agentLogins ?? null;
    const alreadyExpired = logins?.some((login) => login.provider === provider && login.state === "expired") === true;
    if (logins !== null && !alreadyExpired) {
      const next = logins.map((login) => (login.provider === provider ? { ...login, state: "expired" as const } : login));
      await this.db.update(hosts).set({ agentLogins: next }).where(eq(hosts.id, hostId));
    }
    await this.agents.closeOpenQuestions(job.id, "The job is waiting for a new sign-in.");
    await this.chat.post({
      projectId: job.projectId,
      threadId: job.threadRootMessageId,
      kind: "job_status",
      body: `${label} is no longer signed in on host ${hostName}. Job #${String(job.number)} is waiting and continues automatically after the new sign-in.`,
      jobId: job.id,
    });
    // One message in the main chat per project, host and provider: only if no other job is already waiting for it.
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
        body: `${label} is signed out on host ${hostName}. Jobs wait until the host's owner signs in again: Hosts › Sign-ins › "Sign in to ${label}".`,
      });
    }
    await this.announce(job.projectId, job.id);
    await this.scheduler.schedule(job.projectId);
  }

  /**
   * A job's CLI has reached its usage limit (FR-RUN-09): the job does not fail but goes back into the queue with
   * the same number and continues automatically after the reset. The limit applies to all
   * jobs of the same capability on this host (table `usage_limits`); the scheduler does not start them there.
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
      // The new run counts its output from 1 again; the old blocks would otherwise discard it as a retry.
      await tx.delete(jobOutput).where(eq(jobOutput.jobId, job.id));
      return { until, first: existing === undefined };
    });
    if (outcome === undefined) {
      return;
    }
    const label = capabilityLabel(job.capability);
    await this.agents.closeOpenQuestions(job.id, "The usage allowance is used up; the job will run again from the start later.");
    await this.chat.post({
      projectId: job.projectId,
      threadId: job.threadRootMessageId,
      kind: "job_status",
      body: `Usage allowance of ${label} used up. Job #${String(job.number)} is waiting and continues automatically as soon as it is available again.`,
      jobId: job.id,
    });
    if (outcome.first) {
      await this.chat.post({
        projectId: job.projectId,
        threadId: null, chatId: null,
        kind: "system",
        body: `${label} has used up its usage allowance. Affected jobs wait and continue automatically as soon as it is available again; the time is shown on the jobs.`,
      });
    }
    await this.announce(job.projectId, job.id);
    await this.scheduler.schedule(job.projectId);
  }

  /** Reschedule projects with running runners on the host (e.g. after a new sign-in). */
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
   * Time watchdog, second part: expired usage limits are deleted; the projects of the runners on these hosts
   * are rescheduled so that waiting jobs start again. `delete … returning` makes this idempotent with multiple replicas:
   * each row is picked up by only one replica.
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
   * Time watchdog (FR-JOB-09): a job in `assigned` or `running` that has been without a result from the host for longer than the time limit plus grace period
   * becomes `failed`; the host gets `cancelJob` so that the process is ended.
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
      // Time spent waiting for a human (question, review) does not count: the job was not working then.
      const waited = await this.humanWaitMs(job.id, now);
      if (now.getTime() < job.assignedAt.getTime() + job.timeoutMs + waited + this.config.jobWatchdogGraceMs) {
        continue;
      }
      const reason = `Time limit of ${String(Math.round(job.timeoutMs / 1000))} seconds exceeded; the host reported no result.`;
      const updated = await this.db
        .update(jobs)
        .set({ status: "failed", finishedAt: now, error: reason })
        .where(and(eq(jobs.id, job.id), inArray(jobs.status, WATCHED_STATUSES)))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        continue;
      }
      await this.agents.closeOpenQuestions(job.id, "The job's time limit was exceeded.");
      if (candidate.hostId !== null && job.runnerId !== null) {
        await this.pubsub.publish({ type: "hostCancelJob", hostId: candidate.hostId, jobId: job.id });
      }
      await this.chat.post({ projectId: job.projectId, threadId: job.threadRootMessageId, kind: "job_status", body: statusText(job.number, "failed", reason), jobId: job.id });
      await this.announce(job.projectId, job.id);
      await this.startRecovery(job.id);
      await this.planProgress.jobFinished(job.id);
      await this.reportBack(job.id);
      await this.scheduler.schedule(job.projectId);
    }
  }

  /** How long the job has waited for humans so far (all its questions and reviews, an open one until `now`). */
  private async humanWaitMs(jobId: string, now: Date): Promise<number> {
    const questions = await this.db
      .select({ requestId: agentQuestions.requestId, createdAt: agentQuestions.createdAt, answeredAt: agentQuestions.answeredAt, resumedAt: agentQuestions.resumedAt, closedAt: agentQuestions.closedAt })
      .from(agentQuestions)
      .where(eq(agentQuestions.jobId, jobId));
    const [job] = await this.db.select({ resumeRequestId: jobs.resumeRequestId }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    // Waiting for a free slot after the answer does not count either: until then the agent still waits.
    return humanWaitMs(
      questions.map((question) => ({ ...question, answeredAt: question.requestId === job?.resumeRequestId ? null : (question.resumedAt ?? question.answeredAt) })),
      now,
    );
  }

  /**
   * Runners are gone (stopped, failed, host offline): their running jobs go back into the queue (FR-RUN-06).
   */
  async releaseRunners(runnerIds: readonly string[], reason: string): Promise<void> {
    if (runnerIds.length === 0) {
      return;
    }
    const released = await this.db
      .update(jobs)
      .set({ status: "queued", runnerId: null, startedAt: null, assignedAt: null, queueReason: null, usageLimitUntil: null, resumeRequestId: null, blockedReason: null })
      .where(and(inArray(jobs.runnerId, [...runnerIds]), inArray(jobs.status, RUNNER_BOUND_STATUSES)))
      .returning();
    const projectIds = new Set<string>();
    for (const job of released) {
      projectIds.add(job.projectId);
      await this.agents.closeOpenQuestions(job.id, "The runner is no longer available.");
      await this.chat.post({
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
        kind: "job_status",
        body: `Runner no longer available (${reason}): job #${String(job.number)} will be rescheduled.`,
        jobId: job.id,
      });
      await this.announce(job.projectId, job.id);
    }
    for (const projectId of projectIds) {
      await this.scheduler.schedule(projectId);
    }
  }

  /**
   * A host is (again) connected: resend assignments that it has not confirmed and reschedule the projects
   * of its runners.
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

  /** Reports a job as changed (stream subscribers reload it). */
  /**
   * Reports the job as changed. For a coordinator approval run also the assessed job: whether its change set waits for
   * a human (`pendingDecision`) depends on whether the run is still active.
   */
  async announce(projectId: string, jobId: string): Promise<void> {
    await this.pubsub.publish({ type: "jobUpdated", projectId, jobId });
    const [row] = await this.db.select({ reviewsJobId: jobs.reviewsJobId }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (row?.reviewsJobId != null) {
      await this.pubsub.publish({ type: "jobUpdated", projectId, jobId: row.reviewsJobId });
    }
  }

  /** The job with host and owner of the runner; 404 if it does not exist in the project. */
  private async accessRow(projectId: string, jobId: string): Promise<JobAccessRow> {
    const [row] = await this.db
      .select({ job: jobs, hostId: hosts.id, runnerOwnerId: runners.ownerUserId })
      .from(jobs)
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .leftJoin(hosts, eq(hosts.id, runners.hostId))
      .where(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Job not found.");
    }
    return row;
  }

  private async requireView(jobId: string): Promise<Job> {
    const view = await this.view(jobId);
    if (view === undefined) {
      throw new NotFoundException("Job not found.");
    }
    return view;
  }

  private async repositoriesOf(jobId: string): Promise<JobRepository[]> {
    const rows = await this.db.select().from(jobRepositories).where(eq(jobRepositories.jobId, jobId)).orderBy(asc(jobRepositories.alias));
    return rows.map(toRepository);
  }

  /** The last text block of the output; basis of the agent message if the host reports no summary. */
  private async lastTextOutput(jobId: string): Promise<string | undefined> {
    return this.lastTextOutputIn(this.db, jobId);
  }

  private async lastTextOutputIn(executor: Database | Transaction, jobId: string): Promise<string | undefined> {
    const rows = await executor.select({ chunks: jobOutput.chunks }).from(jobOutput).where(eq(jobOutput.jobId, jobId)).orderBy(desc(jobOutput.seq)).limit(TEXT_LOOKBACK_ROWS);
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
        pendingDecision: pendingDecisionColumn(),
        dependsOnJobIds: dependsOnColumn(),
        plannedByJobId: plannedByColumn(),
        work: workColumn(),
        plan: planColumn(),
        scheduleTitle: projectSchedules.title,
      })
      .from(jobs)
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .leftJoin(hosts, eq(hosts.id, runners.hostId))
      .leftJoin(owners, eq(owners.id, runners.ownerUserId))
      .leftJoin(creators, eq(creators.id, jobs.createdByUserId))
      .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
      .leftJoin(projectSchedules, eq(projectSchedules.id, jobs.scheduleId))
      .where(where);
  }
}

/** May the user cancel or restart the job (FR-JOB-08): creator, runner owner, admins. */
function mayAct(membership: WorkspaceMembership, row: JobAccessRow): boolean {
  return mayManageJob(membership, row.job.createdByUserId, row.runnerOwnerId);
}

/** Task of the conflict job: merge the base branches of the repositories into the existing branch and resolve conflicts. */
function conflictInstruction(branch: string, defaults: readonly { readonly alias: string; readonly defaultBranch: string }[]): string {
  const bases = defaults.map((repository) => `- ${repository.alias}: origin/${repository.defaultBranch}`).join("\n");
  return [
    `The branch ${branch} has merge conflicts with the base branches. Work on the existing branch ${branch}, not on a new one.`,
    'Fetch the state of the base branches with "git fetch origin", merge them into the branch and resolve all conflicts sensibly.',
    "Afterwards run the tests as far as possible and finish the merge with a commit. hello-orca commits and pushes the branch itself afterwards, you do not need to push.",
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

/** The newest agent message in a job's thread, as the database delivers it as JSON (`created_at` in ms). */
const LatestReplyRow = z.object({ id: z.uuid(), body: z.string(), createdAt: z.number() }).nullable();

/**
 * Subquery: the job's newest agent message in its thread, without plan messages (the plan card shows those)
 * and without questions (they appear as their own card in the main chat).
 * Index `chat_messages_thread_id_idx` covers the lookup over the thread.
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

/** Subquery: IDs of the direct predecessors (FR-JOB-12) as a JSON list; index `job_dependencies_pk` covers the lookup. */
function dependsOnColumn(): SQL {
  return sql`coalesce((select json_agg(d.depends_on_job_id order by d.depends_on_job_id) from ${jobDependencies} d where d.job_id = ${jobs.id}), '[]'::json)`;
}

/** Subquery: the coordinator run whose plan created the job (via `plan_tasks.job_id`). */
/**
 * The work a job belongs to: if its root message is in a thread, the job that owns that thread (`{ jobId, threadId }`
 * as JSON); `null` if the root message is in a main channel.
 */
function workColumn(): SQL {
  return sql`(select json_build_object('threadId', m.thread_id, 'jobId', (select w.id from ${jobs} w where w.thread_root_message_id = m.thread_id limit 1)) from ${chatMessages} m where m.id = ${jobs.threadRootMessageId} and m.thread_id is not null)`;
}

/** The plan of a coordinator run as `{ id, status }` JSON; `null` without a plan. */
function planColumn(): SQL {
  return sql`(select json_build_object('id', p.id, 'status', p.status) from ${plans} p where p.coordinator_job_id = ${jobs.id} limit 1)`;
}

const PlanRef = z.object({ id: z.uuid(), status: PlanStatus }).nullable();

const WorkRow = z.object({ threadId: z.uuid(), jobId: z.uuid().nullable() }).nullable();

function plannedByColumn(): SQL {
  return sql`(select p.coordinator_job_id from ${planTasks} t inner join ${plans} p on p.id = t.plan_id where t.job_id = ${jobs.id} limit 1)`;
}

const JobIdList = z.array(z.uuid());

function toReply(value: unknown): JobReply | null {
  const row = LatestReplyRow.parse(value ?? null);
  return row === null ? null : { messageId: row.id, body: row.body, createdAt: toIso(new Date(row.createdAt)) };
}

/** The job's message projection for display (FR-JOB-11). */
export function toJob(row: {
  job: JobRow;
  hostName: string | null;
  runnerOwnerName: string | null;
  createdByName: string | null;
  latestReply?: unknown;
  changeSetStatus?: ChangeSetStatus | null;
  pendingDecision?: unknown;
  dependsOnJobIds?: unknown;
  plannedByJobId?: unknown;
  work?: unknown;
  plan?: unknown;
  scheduleTitle?: string | null;
}): Job {
  const { job } = row;
  const work = WorkRow.parse(row.work ?? null);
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
    effort: job.effort,
    instruction: job.instruction,
    repositoryAliases: job.repositoryAliases,
    createdById: job.createdByUserId,
    createdByName: row.createdByName,
    priority: job.priority,
    status: waitsForSlot(job) ? "queued" : job.status,
    runnerId: job.runnerId,
    hostName: row.hostName,
    runnerOwnerName: row.runnerOwnerName,
    queueReason: job.queueReason,
    waitingForLogin: job.status === "queued" ? (job.waitingForLogin ?? null) : null,
    usageLimitUntil: job.usageLimitUntil === null ? null : toIso(job.usageLimitUntil),
    error: job.error,
    threadRootMessageId: job.threadRootMessageId,
    workJobId: work?.jobId ?? null,
    workThreadId: work?.threadId ?? job.threadRootMessageId,
    branch: job.branch,
    attempt: job.attempt,
    retryOfJobId: job.retryOfJobId,
    requestedByJobId: job.requestedByJobId,
    coordinator: job.coordinator,
    verify: job.verifyOk === null ? null : { ok: job.verifyOk, repairRounds: job.verifyRepairRounds ?? 0, command: job.verifyCommand },
    chainHeld: job.status === "queued" && job.chainHeldAt !== null,
    activity: job.activity,
    latestReply: toReply(row.latestReply),
    changeSetStatus: row.changeSetStatus ?? null,
    pendingDecision: toPendingDecision(row.pendingDecision ?? null),
    dependsOnJobIds: JobIdList.parse(row.dependsOnJobIds ?? []),
    plannedByJobId: z.uuid().nullable().parse(row.plannedByJobId ?? null),
    plan: PlanRef.parse(row.plan ?? null),
    schedule: job.scheduleId === null || row.scheduleTitle === undefined || row.scheduleTitle === null ? null : { id: job.scheduleId, title: row.scheduleTitle },
    reviewsJobId: job.reviewsJobId,
    usage:
      job.inputTokens === null || job.outputTokens === null
        ? null
        : { costUsd: job.costUsd, inputTokens: job.inputTokens, outputTokens: job.outputTokens, cacheTokens: job.cacheTokens ?? 0, cacheWriteTokens: job.cacheWriteTokens, contextTokens: job.contextTokens },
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

/** Allowed status changes that the host reports. `undefined`: the change is not allowed. */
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

function blockedError(reason: string | null): string | undefined {
  return reason === null ? undefined : `${BLOCKED_ERROR_PREFIX}${reason}`;
}

function statusText(number: number, status: JobStatus, error: string | undefined): string {
  const label = `Job #${String(number)}`;
  switch (status) {
    case "running":
      return `${label} is running.`;
    case "waiting_for_input":
      return `${label} is waiting for an answer.`;
    case "succeeded":
      return `${label} finished successfully.`;
    case "failed":
      return error === undefined ? `${label} failed.` : `${label} failed: ${error}`;
    case "cancelled":
      return `${label} was cancelled.`;
    case "queued":
    case "assigned":
      return `${label}: ${status}.`;
  }
}

/** The chat text of a result: status plus per repository the state (PR, comparison, no changes, error). */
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
    parts.push(`Comparison: ${repository.compareUrl}`);
  }
  if (repository.error !== null) {
    parts.push(`Error: ${repository.error}`);
  }
  if (parts.length === 0) {
    parts.push(repository.commitCount === 0 ? "no changes" : `${String(repository.commitCount)} commits, not pushed`);
  }
  return parts.join(" · ");
}

/** First line of a text, shortened to 120 characters (for notes in the chat). */
function firstLineOf(text: string): string {
  const line = text.split("\n")[0]?.trim() ?? "";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/** Sum of the waiting times of a job's questions; an unanswered, still open question counts until `now`. */
export function humanWaitMs(questions: readonly { readonly createdAt: Date; readonly answeredAt: Date | null; readonly closedAt: Date | null }[], now: Date): number {
  let total = 0;
  for (const question of questions) {
    const end = question.answeredAt ?? question.closedAt ?? now;
    total += Math.max(0, end.getTime() - question.createdAt.getTime());
  }
  return total;
}

/**
 * Plain answer in the thread when a human writes while the job is running: how long it runs, what it is doing and its
 * latest output. The message itself stays in the thread; the agent reads it between its steps.
 */
/** Last sentence of the state answer; also how the server recognizes it. */
const RUNNING_STATE_MARKER = "Your message stays here; the agent reads new messages between its steps. Once it is done, a reply here continues the work.";

export function runningStateText(job: Pick<JobRow, "number" | "agentHandle" | "status" | "resumeRequestId" | "activity" | "startedAt" | "assignedAt">, lastOutput: string | undefined, now: Date): string {
  const since = job.startedAt ?? job.assignedAt;
  const minutes = since === null ? undefined : Math.max(0, Math.round((now.getTime() - since.getTime()) / 60_000));
  const state = waitsForSlot(job) ? "is waiting for a free slot" : job.status === "waiting_for_input" ? "is waiting for an answer" : job.status === "assigned" ? "is starting" : "is still running";
  const lines = [`#${String(job.number)} (@${job.agentHandle}) ${state}${minutes === undefined ? "" : ` (${minutes === 0 ? "just started" : `for ${String(minutes)} min`})`}.`];
  if (job.activity !== null && job.activity !== "") {
    lines.push(`Now: ${job.activity.replace(/[.…]$/, "")}.`);
  }
  const output = lastOutput?.replace(/\s+/g, " ").trim() ?? "";
  if (output !== "") {
    lines.push(`Latest from the agent: ${output.length > 400 ? `${output.slice(0, 399)}…` : output}`);
  }
  lines.push(RUNNING_STATE_MARKER);
  // One paragraph: status lines are shown as plain text.
  return lines.join(" ");
}

/** Appends a note to a prompt text; a text that would become too long for the host stays as it is. */
function withNote(text: string, note: string): string {
  if (note === "") {
    return text;
  }
  const joined = text === "" ? note : `${text}\n\n${note}`;
  return joined.length > JOB_PROMPT_TEXT_MAX ? text : joined;
}
