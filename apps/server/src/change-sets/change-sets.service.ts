import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type AgentOutcome,
  type ChangeSet,
  type ChangeSetRepositoryReport,
  type MergeChangeSetInput,
  type MergeChangeSetMessage,
  type MergeRepositorySpec,
  type MergeSettings,
  type MergeResultMessage,
  type PrStatusMessage,
  type RefreshChangeSetMessage,
  type UpdateMergeSettingsRequest,
} from "@orca/protocol";
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { ChatService } from "../chat/chat.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type ChangeSetRow, changeSets, chatMessages, jobRepositories, type JobRepositoryRow, type JobRow, jobs, projectRepositories, projects, users, workspaceMembers } from "../db/schema.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { JobsService } from "../jobs/jobs.service.js";
import { mayApproveChangeSet } from "../jobs/job-permissions.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import {
  AUTO_MERGE_GIVE_UP_REASON,
  type AutoMergeDecision,
  approvalStep,
  autoMergeDecision,
  autoMergeGivenUp,
  changeSetMembers,
  changeSetStatusLabel,
  conflictReason,
  inMergeOrder,
  isReadyForApproval,
  mergeableByOrca,
  prStateLabel,
  statusAfterMerge,
  statusAfterRefresh,
} from "./change-set-rules.js";
import { type ReviewHumanMessage, type ReviewTrigger } from "./change-set-review.js";

/** How many human messages of the work's thread the approval run sees. */
const HUMAN_MESSAGES_FOR_REVIEW = 8;
/** How long after its creation a change set with unknown mergeability is re-queried (`mergeabilitySweep`). */
const MERGEABILITY_RETRY_MS = 24 * 60 * 60 * 1000;
import { type ChangeSetContext, changeSetViewOf, loadChangeSetContext, planStatusOfJob, type RunnerContext, runnerOfflineText, runnerReady } from "./change-set-loader.js";

/** States in which a merge run is running or being prepared; queries and approvals are blocked then. */
const MERGE_BUSY: readonly ChangeSet["status"][] = ["approved", "merging"];
/** States in which an older change set of the same pull request is replaced by a newer one. */
const REPLACEABLE: ChangeSet["status"][] = ["open", "conflict", "failed"];
/**
 * States before a query in which auto-merge evaluates the change set. `failed` and `partially_merged` are missing
 * on purpose: after a failed merge, hello-orca does not try again by itself.
 */
const AUTO_MERGE_FROM: readonly ChangeSet["status"][] = ["open", "conflict", "closed"];

/**
 * Change sets (FR-MERGE-01..04, FR-CHAT-06, FR-NOTI-01): approval and merge via the job's runner, query of the
 * PR state, answers from the host and the messages in the chat. hello-orca stores no repo secrets; GitHub commands run
 * in the job owner's runner (FR-REPO-03).
 */
@Injectable()
export class ChangeSetsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
  ) {}

  /** After a final result (FR-MERGE-02): create a change set if a pushed repository has a PR; then query the PR state once. */
  async onJobResult(hostId: string, jobId: string): Promise<void> {
    const context = await loadChangeSetContext(this.db, jobId);
    if (context === undefined || context.runner?.hostId !== hostId) {
      return;
    }
    const members = changeSetMembers(context.repositories);
    if (!members.some((member) => member.prNumber !== null)) {
      return;
    }
    const replaced = await this.db.transaction(async (tx) => {
      await tx.insert(changeSets).values({ jobId, status: "open" }).onConflictDoNothing({ target: changeSets.jobId });
      return this.replaceOlder(tx, context.project.id, jobId, members);
    });
    for (const olderJobId of replaced) {
      await this.jobs.announce(context.project.id, olderJobId);
    }
    const changeSetId = context.changeSet?.id ?? (await loadChangeSetContext(this.db, jobId))?.changeSet?.id;
    if (changeSetId === undefined) {
      return;
    }
    await this.pubsub.publish({ type: "hostRefreshChangeSet", hostId, jobId, changeSetId });
    await this.jobs.announce(context.project.id, jobId);
  }

  /**
   * A pull request has one change set: if earlier jobs (of the same plan, follow-up tasks) pushed to the same PR,
   * this job's change set replaces their still-open ones. Approved, running or finished ones stay. Returns the
   * jobs whose change set was removed.
   */
  private async replaceOlder(tx: Transaction, projectId: string, jobId: string, members: readonly JobRepositoryRow[]): Promise<string[]> {
    const urls = members.map((member) => member.pullRequestUrl).filter((url): url is string => url !== null);
    if (urls.length === 0) {
      return [];
    }
    const older = await tx
      .selectDistinct({ changeSetId: changeSets.id, jobId: changeSets.jobId })
      .from(changeSets)
      .innerJoin(jobs, eq(jobs.id, changeSets.jobId))
      .innerJoin(jobRepositories, eq(jobRepositories.jobId, changeSets.jobId))
      .where(
        and(
          eq(jobs.projectId, projectId),
          ne(changeSets.jobId, jobId),
          inArray(changeSets.status, REPLACEABLE),
          inArray(jobRepositories.pullRequestUrl, urls),
        ),
      );
    if (older.length === 0) {
      return [];
    }
    await tx.delete(changeSets).where(inArray(changeSets.id, older.map((row) => row.changeSetId)));
    return older.map((row) => row.jobId);
  }

  /** PR state from the host (FR-CHAT-06): update rows, determine the state anew, notify on new readiness. */
  async applyPrStatus(hostId: string, message: PrStatusMessage): Promise<void> {
    const context = await this.contextOfHost(hostId, message.jobId, message.changeSetId);
    if (context?.changeSet === undefined || MERGE_BUSY.includes(context.changeSet.status)) {
      return;
    }
    const changeSet = context.changeSet;
    const reports = new Map(message.repositories.map((report): [string, ChangeSetRepositoryReport] => [report.alias, report]));
    const { members, status } = await this.db.transaction(async (tx) => {
      for (const repository of context.repositories) {
        const report = reports.get(repository.alias);
        if (report === undefined || repository.prNumber === null) {
          continue;
        }
        await tx
          .update(jobRepositories)
          .set({
            prState: report.prState,
            mergeable: report.mergeable ?? repository.mergeable,
            // An older host reports no checks: the previous state (or `null` = unknown) stays.
            checks: report.checks ?? repository.checks,
            mergeError: report.error ?? null,
          })
          .where(eq(jobRepositories.id, repository.id));
      }
      const refreshed = await tx.select().from(jobRepositories).where(eq(jobRepositories.jobId, message.jobId));
      const next = changeSetMembers(refreshed);
      const nextStatus = statusAfterRefresh(changeSet.status, next, mergeableByOrca(next));
      await tx
        .update(changeSets)
        .set({
          status: nextStatus,
          error: errorAfterRefresh(nextStatus, next),
          ...(nextStatus === "merged" ? { mergedAt: new Date() } : {}),
        })
        .where(eq(changeSets.id, changeSet.id));
      return { members: next, status: nextStatus };
    });
    const decision = await this.autoMergeAfterRefresh(context, changeSet, members, status);
    // With auto-merge hello-orca merges itself or has already asked the coordinator because of the block
    // (`noticeAutoMerge`); a second "ready for approval" next to it would be contradictory.
    if (decision === undefined && !context.project.autoMerge && context.job.closedAt === null) {
      await this.requestApproval(context, changeSet, members);
    }
    await this.jobs.announce(context.project.id, context.job.id);
    // A plan may be waiting for this merge (`startAfter`).
    if (status === "merged") {
      await this.scheduler.schedule(context.project.id);
    }
  }

  /**
   * Auto-merge after a PR query (project setting `autoMerge`): evaluates the change set, on `merge` starts the
   * merge without a user and reports `blocked` once in the main chat (only if the reason changes). `undefined` if
   * auto-merge does not apply here (off, other state, merge already running).
   */
  private async autoMergeAfterRefresh(
    context: ChangeSetContext,
    previous: ChangeSetRow,
    members: readonly JobRepositoryRow[],
    status: ChangeSetRow["status"],
  ): Promise<AutoMergeDecision | undefined> {
    // A closed job (by the coordinator via `close_job`) is no longer merged automatically.
    if (!context.project.autoMerge || context.job.closedAt !== null || !AUTO_MERGE_FROM.includes(previous.status) || !AUTO_MERGE_FROM.includes(status)) {
      return undefined;
    }
    const decision = autoMergeDecision(members, await planStatusOfJob(this.db, context.job.id), context.verify);
    const noticed = previous.autoMergeNotice;
    switch (decision.kind) {
      case "blocked":
        await this.noticeAutoMerge(context, previous, decision.reason, status === "conflict");
        return decision;
      case "wait":
        if (decision.until === "github" && autoMergeGivenUp(previous.createdAt, new Date())) {
          await this.noticeAutoMerge(context, previous, AUTO_MERGE_GIVE_UP_REASON);
          return { kind: "blocked", reason: AUTO_MERGE_GIVE_UP_REASON };
        }
        break;
      case "merge":
        if (status === "open" && runnerReady(context.runner)) {
          if (await this.startMerge(context, context.runner, members, null, () => autoMergeStartText(context))) {
            return decision;
          }
          return undefined;
        }
        break;
    }
    if (noticed !== null) {
      await this.db.update(changeSets).set({ autoMergeNotice: null }).where(eq(changeSets.id, previous.id));
    }
    return decision;
  }

  /**
   * Reports in the main chat why hello-orca does not merge a change set automatically. The reason is stored on the change set and
   * only reported if it changes (atomic, so that two replicas do not report twice).
   */
  private async noticeAutoMerge(context: ChangeSetContext, changeSet: Pick<ChangeSetRow, "id">, reason: string, conflict = false): Promise<void> {
    const updated = await this.db
      .update(changeSets)
      .set({ autoMergeNotice: reason })
      .where(and(eq(changeSets.id, changeSet.id), sql`${changeSets.autoMergeNotice} is distinct from ${reason}`))
      .returning({ id: changeSets.id });
    if (updated.length === 0) {
      return;
    }
    // Conflict: let an agent resolve it once; its change set replaces this one and is merged automatically again.
    const resolver = conflict ? await this.jobs.autoResolveConflicts(context.project.id, context.job.id) : undefined;
    // Otherwise the coordinator decides: it merges itself if justifiable, or asks specifically in the main chat.
    if (resolver === undefined && (await this.startReview(context, { kind: "blocked", reason }))) {
      return;
    }
    const next =
      resolver === undefined
        ? ""
        : ` hello-orca has @${resolver.agentHandle} resolve the conflict (job #${String(resolver.number)}) and then merges automatically.`;
    await this.chat.post({
      projectId: context.project.id,
      threadId: context.job.threadRootMessageId,
      kind: "system",
      body: `Change set #${String(context.job.number)} is not merged automatically: ${reason}.${next}`,
      jobId: context.job.id,
    });
  }

  /**
   * Regular auto-merge check (called by the `AutoMergeWatcher`): open change sets in projects with
   * auto-merge that are waiting on GitHub (checks, mergeability) are re-queried at the runner; after two hours since
   * creation hello-orca gives up and reports it once. Works via the database and is harmless with multiple replicas.
   */
  async autoMergeSweep(now: Date = new Date()): Promise<void> {
    const candidates = await this.db
      .select({ jobId: changeSets.jobId })
      .from(changeSets)
      .innerJoin(jobs, eq(jobs.id, changeSets.jobId))
      .innerJoin(projects, eq(projects.id, jobs.projectId))
      .where(and(eq(changeSets.status, "open"), eq(projects.autoMerge, true), isNull(jobs.closedAt), sql`${changeSets.autoMergeNotice} is distinct from ${AUTO_MERGE_GIVE_UP_REASON}`));
    for (const { jobId } of candidates) {
      const context = await loadChangeSetContext(this.db, jobId);
      const changeSet = context?.changeSet;
      if (context === undefined || changeSet?.status !== "open" || !context.project.autoMerge) {
        continue;
      }
      const decision = autoMergeDecision(changeSetMembers(context.repositories), await planStatusOfJob(this.db, jobId), context.verify);
      if (decision.kind === "blocked" || (decision.kind === "wait" && decision.until === "plan")) {
        continue;
      }
      if (decision.kind === "wait" && autoMergeGivenUp(changeSet.createdAt, now)) {
        await this.noticeAutoMerge(context, changeSet, AUTO_MERGE_GIVE_UP_REASON);
        continue;
      }
      if (runnerReady(context.runner)) {
        await this.pubsub.publish({ type: "hostRefreshChangeSet", hostId: context.runner.hostId, jobId, changeSetId: changeSet.id });
      }
    }
  }

  /**
   * Regular check for projects without auto-merge (called by the `AutoMergeWatcher`). Right after a push GitHub often has not
   * computed yet whether a pull request is mergeable, and its checks are still running. Such change sets are re-queried until
   * the approval was requested (at most `MERGEABILITY_RETRY_MS` since creation); `applyPrStatus` then asks. While the plan is
   * still running, nothing is queried: the next step usually replaces the change set.
   */
  async mergeabilitySweep(now: Date = new Date()): Promise<void> {
    const candidates = await this.db
      .selectDistinct({ jobId: changeSets.jobId })
      .from(changeSets)
      .innerJoin(jobs, eq(jobs.id, changeSets.jobId))
      .innerJoin(projects, eq(projects.id, jobs.projectId))
      .innerJoin(jobRepositories, eq(jobRepositories.jobId, changeSets.jobId))
      .where(
        and(
          eq(changeSets.status, "open"),
          eq(projects.autoMerge, false),
          isNull(projects.archivedAt),
          isNull(jobs.closedAt),
          isNotNull(jobRepositories.prNumber),
          eq(jobRepositories.prState, "open"),
          isNull(changeSets.approvalRequestedAt),
          or(isNull(jobRepositories.mergeable), eq(jobRepositories.mergeable, true)),
          gte(changeSets.createdAt, new Date(now.getTime() - MERGEABILITY_RETRY_MS)),
        ),
      );
    for (const { jobId } of candidates) {
      if ((await planStatusOfJob(this.db, jobId)) === "executing") {
        continue;
      }
      const context = await loadChangeSetContext(this.db, jobId);
      if (context?.changeSet?.status === "open" && runnerReady(context.runner)) {
        await this.pubsub.publish({ type: "hostRefreshChangeSet", hostId: context.runner.hostId, jobId, changeSetId: context.changeSet.id });
      }
    }
  }

  /** Result of a merge run from the host: rows, state and audit entry; the thread gets the state per repository and at the end. */
  async applyMergeResult(hostId: string, message: MergeResultMessage): Promise<void> {
    const context = await this.contextOfHost(hostId, message.jobId, message.changeSetId);
    if (context?.changeSet?.status !== "merging") {
      return;
    }
    const changeSet = context.changeSet;
    const status = statusAfterMerge(message.status);
    const now = new Date();
    const applied = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(changeSets)
        .set({ status, mergedAt: status === "merged" ? now : null, error: message.error ?? null })
        .where(and(eq(changeSets.id, changeSet.id), eq(changeSets.status, "merging")))
        .returning({ id: changeSets.id });
      if (updated.length === 0) {
        return false;
      }
      for (const report of message.repositories) {
        const repository = context.repositories.find((row) => row.alias === report.alias);
        if (repository === undefined) {
          continue;
        }
        await tx
          .update(jobRepositories)
          .set({
            prState: report.prState,
            mergeable: report.mergeable ?? repository.mergeable,
            mergeCommitSha: report.mergeCommitSha ?? repository.mergeCommitSha,
            mergeError: report.error ?? null,
          })
          .where(eq(jobRepositories.id, repository.id));
      }
      if (changeSet.approvedBy !== null) {
        await this.audit.record(tx, {
          workspaceId: context.workspaceId,
          actorUserId: changeSet.approvedBy,
          action: status === "merged" ? "change_set.merged" : "change_set.merge_failed",
          target: targetOf(context, changeSet.id, status),
        });
      }
      return true;
    });
    if (!applied) {
      return;
    }
    const number = context.job.number;
    for (const report of message.repositories) {
      await this.chat.post({
        projectId: context.project.id,
        threadId: context.job.threadRootMessageId,
        kind: "job_status",
        body: `Merge "${report.alias}": ${repositoryResultText(report)}`,
        jobId: context.job.id,
      });
    }
    await this.chat.post({
      projectId: context.project.id,
      threadId: context.job.threadRootMessageId,
      kind: "job_status",
      body: finalMergeText(number, message),
      jobId: context.job.id,
    });
    if (status === "conflict" && context.project.autoMerge) {
      const alias = message.repositories.find((report) => report.prState === "conflict")?.alias ?? message.repositories[0]?.alias ?? "a repository";
      await this.noticeAutoMerge(context, changeSet, conflictReason(alias), true);
    }
    await this.jobs.announce(context.project.id, context.job.id);
    // A plan may be waiting for this merge (`startAfter`).
    await this.scheduler.schedule(context.project.id);
  }

  /** The `mergeChangeSet` message for the host; `undefined` if the change set should not (or no longer) be merged. */
  async mergeMessage(hostId: string, jobId: string, changeSetId: string): Promise<MergeChangeSetMessage | undefined> {
    const context = await this.contextOfHost(hostId, jobId, changeSetId);
    if (context === undefined || context.changeSet?.status !== "merging" || context.runner === undefined) {
      return undefined;
    }
    const repositories = orderedSpecs(context);
    if (repositories === undefined) {
      return undefined;
    }
    return {
      type: "mergeChangeSet",
      jobId,
      changeSetId,
      runnerId: context.runner.runnerId,
      repositories,
      method: context.project.mergeMethod,
    };
  }

  /** The `refreshChangeSet` message for the host; `undefined` if there are no PRs or a merge is running. */
  async refreshMessage(hostId: string, jobId: string, changeSetId: string): Promise<RefreshChangeSetMessage | undefined> {
    const context = await this.contextOfHost(hostId, jobId, changeSetId);
    if (context?.changeSet === undefined || MERGE_BUSY.includes(context.changeSet.status) || context.runner === undefined) {
      return undefined;
    }
    const repositories = orderedSpecs(context);
    if (repositories === undefined || repositories.length === 0) {
      return undefined;
    }
    return { type: "refreshChangeSet", jobId, changeSetId, runnerId: context.runner.runnerId, repositories };
  }

  /** Approval and merge (FR-MERGE-03/04): checks permission, state and runner, sets the order and sends `mergeChangeSet`. */
  async approveAndMerge(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<ChangeSet> {
    const context = await this.contextInProject(membership, projectId, jobId);
    if (!mayApproveChangeSet(membership, context.project.membersMayMerge, context.job.createdByUserId)) {
      throw new ForbiddenException("Approving and merging is only allowed for owners, admins or the job's creator, if members may do that.");
    }
    const changeSet = context.changeSet;
    if (changeSet === undefined) {
      throw new ConflictException("This job has no change set.");
    }
    const blocker = approvalBlocker(context);
    if (blocker !== undefined) {
      throw new ConflictException(blocker);
    }
    if (!runnerReady(context.runner)) {
      throw new ConflictException(runnerOfflineText(context.runner));
    }
    const runner = context.runner;
    const started = await this.startMerge(context, runner, changeSetMembers(context.repositories), membership.userId, (approved) =>
      `Change set #${String(context.job.number)} approved by ${approved.approverName ?? "a member"}. Merge method: ${context.project.mergeMethod}.`,
    );
    if (!started) {
      throw new ConflictException("The change set has changed in the meantime; please reload.");
    }
    return viewOrThrow(await this.contextInProject(membership, projectId, jobId), membership);
  }

  /**
   * The shared part of approval and auto-merge: state `open` → `approved` (with `approvedBy`, `null` for
   * auto-merge), set the merge order, messages in the job thread, then `merging` and `hostMergeChangeSet` to the runner.
   * Audit entry `change_set.approved` only for humans: auto-merge has no user, which `audit_log` requires;
   * it appears in the job thread. `false` if the change set was no longer `open` (e.g. started by another replica).
   */
  private async startMerge(
    context: ChangeSetContext,
    runner: RunnerContext,
    allMembers: readonly JobRepositoryRow[],
    approvedBy: string | null,
    approvalText: (approved: ChangeSetContext) => string,
  ): Promise<boolean> {
    const changeSet = context.changeSet;
    if (changeSet === undefined) {
      return false;
    }
    const projectId = context.project.id;
    const jobId = context.job.id;
    const members = inMergeOrder(allMembers, context.project.mergeOrder);
    const claimed = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(changeSets)
        .set({ status: "approved", approvedBy, approvedAt: new Date(), error: null, autoMergeNotice: null })
        .where(and(eq(changeSets.id, changeSet.id), eq(changeSets.status, "open")))
        .returning({ id: changeSets.id });
      if (updated.length === 0) {
        return false;
      }
      for (const [index, member] of members.entries()) {
        await tx.update(jobRepositories).set({ mergeOrder: index }).where(eq(jobRepositories.id, member.id));
      }
      if (approvedBy !== null) {
        await this.audit.record(tx, {
          workspaceId: context.workspaceId,
          actorUserId: approvedBy,
          action: "change_set.approved",
          target: targetOf(context, changeSet.id, "approved"),
        });
      }
      return true;
    });
    if (!claimed) {
      return false;
    }
    const approved = await loadChangeSetContext(this.db, jobId);
    await this.chat.post({
      projectId,
      threadId: context.job.threadRootMessageId,
      kind: "job_status",
      body: approvalText(approved ?? context),
      jobId,
    });
    await this.chat.post({
      projectId,
      threadId: context.job.threadRootMessageId,
      kind: "job_status",
      body: `Merge of change set #${String(context.job.number)} starts in this order: ${members.map((member) => member.alias).join(" → ")}.`,
      jobId,
    });
    await this.db
      .update(changeSets)
      .set({ status: "merging" })
      .where(and(eq(changeSets.id, changeSet.id), eq(changeSets.status, "approved")));
    await this.pubsub.publish({ type: "hostMergeChangeSet", hostId: runner.hostId, jobId, changeSetId: changeSet.id });
    await this.jobs.announce(projectId, jobId);
    return true;
  }

  /**
   * Hands the decision about a change set to the coordinator (approval run). `false` if no run starts
   * (no coordinator, one already open); the caller then reports itself as before.
   */
  private async startReview(context: ChangeSetContext, trigger: ReviewTrigger): Promise<boolean> {
    const creator = await this.creatorOf(context.job.createdByUserId);
    return this.jobs.startChangeSetReview({
      jobId: context.job.id,
      mention: trigger.kind === "ready" ? creator : undefined,
      facts: {
        number: context.job.number,
        agentHandle: context.job.agentHandle,
        instruction: context.job.instruction,
        creatorHandle: creator?.handle ?? null,
        trigger,
        autoMerge: context.project.autoMerge,
        mergeMethod: context.project.mergeMethod,
        repositories: changeSetMembers(context.repositories).map((member) => ({
          alias: member.alias,
          branch: member.branch,
          commitCount: member.commitCount,
          pullRequestUrl: member.pullRequestUrl,
          prState: member.prState,
          mergeable: member.mergeable,
          checks: member.checks,
        })),
        plan: context.plan,
        humanMessages: await this.humanMessagesSince(context.job),
      },
    });
  }

  /** The thread of the work a job belongs to: its own thread, or the outer one if the job is a sub-task in it. */
  private async workThreadOf(job: Pick<JobRow, "threadRootMessageId">): Promise<string> {
    const [root] = await this.db.select({ threadId: chatMessages.threadId }).from(chatMessages).where(eq(chatMessages.id, job.threadRootMessageId)).limit(1);
    return root?.threadId ?? job.threadRootMessageId;
  }

  /** The latest messages humans wrote in the work's thread since the job was created (oldest first). */
  private async humanMessagesSince(job: Pick<JobRow, "threadRootMessageId" | "createdAt" | "projectId">): Promise<ReviewHumanMessage[]> {
    const thread = await this.workThreadOf(job);
    const rows = await this.db
      .select({ id: chatMessages.id, body: chatMessages.body, at: chatMessages.createdAt, author: users.displayName })
      .from(chatMessages)
      .leftJoin(users, eq(users.id, chatMessages.authorUserId))
      .where(and(eq(chatMessages.projectId, job.projectId), eq(chatMessages.threadId, thread), eq(chatMessages.kind, "human"), gte(chatMessages.createdAt, job.createdAt)))
      .orderBy(desc(chatMessages.createdAt))
      .limit(HUMAN_MESSAGES_FOR_REVIEW);
    return rows.reverse().map((row) => ({ id: row.id, author: row.author ?? "Someone", at: row.at, text: row.body }));
  }

  /**
   * `merge_change_set`: the coordinator approves a job's change set. Allowed if "Auto-merge" is on
   * or a human who may approve triggered the coordinator run themselves (then the approval counts as theirs).
   * Rejected is everything that also prevents a manual approval, red or running checks and, without a human, a
   * plan that is still running.
   */
  async mergeForCoordinator(coordinator: Pick<JobRow, "projectId" | "number" | "coordinator" | "createdByUserId" | "recoversJobId" | "reviewsJobId">, input: MergeChangeSetInput): Promise<AgentOutcome> {
    if (!coordinator.coordinator) {
      return failed("Only the coordinator can merge change sets.");
    }
    const [target] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.projectId, coordinator.projectId), eq(jobs.number, input.job)))
      .orderBy(desc(jobs.attempt))
      .limit(1);
    const context = target === undefined ? undefined : await loadChangeSetContext(this.db, target.id);
    if (context?.changeSet === undefined) {
      return failed(`Job #${String(input.job)} has no change set. A later attempt or step on the same branch may have taken it over.`);
    }
    const approver = input.approvalMessageId === undefined ? await this.humanApprover(context, coordinator) : await this.approverInThread(context, input.approvalMessageId);
    if (input.approvalMessageId !== undefined && approver === undefined) {
      return failed("That message is not an approval hello-orca can accept: it must be a human's message in this work's thread, written after the job started, by someone who may approve the change set. Ask the human instead.");
    }
    if (!context.project.autoMerge && approver === undefined) {
      return failed("\"Auto-merge\" is off in this project. Ask a human whether they approve the change set.");
    }
    const blocker = approvalBlocker(context);
    if (blocker !== undefined) {
      return failed(blocker);
    }
    const members = changeSetMembers(context.repositories);
    const planStatus = context.plan?.status ?? null;
    if (approver === undefined && planStatus === "executing") {
      return failed(`The plan of #${String(context.plan?.coordinatorNumber ?? 0)} is still running; hello-orca merges automatically as soon as it is done.`);
    }
    // The coordinator itself assessed the plan; only PRs and checks count here.
    const decision = autoMergeDecision(members, null, context.verify);
    if (decision.kind !== "merge") {
      return failed(`Not mergeable: ${decision.reason}.`);
    }
    if (!runnerReady(context.runner)) {
      return failed(runnerOfflineText(context.runner));
    }
    const runner = context.runner;
    const reason = input.reason;
    const started = await this.startMerge(context, runner, members, approver?.id ?? null, () =>
      approver === undefined
        ? `Change set #${String(context.job.number)} approved by the coordinator (#${String(coordinator.number)}): ${reason} Merge method: ${context.project.mergeMethod}.`
        : `Change set #${String(context.job.number)} approved by the coordinator on behalf of ${approver.name} (#${String(coordinator.number)}): ${reason} Merge method: ${context.project.mergeMethod}.`,
    );
    if (!started) {
      return failed("The change set has changed in the meantime (e.g. already approved).");
    }
    return { ok: true, result: { tool: "merge_change_set", jobNumber: context.job.number } };
  }

  /**
   * The human who approved in words in the work's thread (`approvalMessageId` of `merge_change_set`): only a human's
   * message in that thread, written after the job was created, by a member who could also approve by hand.
   */
  private async approverInThread(context: ChangeSetContext, messageId: string): Promise<{ id: string; name: string } | undefined> {
    const [message] = await this.db
      .select({ authorUserId: chatMessages.authorUserId, threadId: chatMessages.threadId, kind: chatMessages.kind, createdAt: chatMessages.createdAt, projectId: chatMessages.projectId })
      .from(chatMessages)
      .where(eq(chatMessages.id, messageId))
      .limit(1);
    if (message?.kind !== "human" || message.authorUserId === null || message.projectId !== context.job.projectId || message.createdAt < context.job.createdAt) {
      return undefined;
    }
    if (message.threadId !== (await this.workThreadOf(context.job))) {
      return undefined;
    }
    return this.approverFor(context, message.authorUserId);
  }

  /**
   * The human on whose behalf the coordinator may approve: only for a run that a human triggered themselves
   * (not failure analysis or approval run), and only if that human could also approve the change set by hand.
   */
  private async humanApprover(
    context: ChangeSetContext,
    coordinator: Pick<JobRow, "createdByUserId" | "recoversJobId" | "reviewsJobId">,
  ): Promise<{ id: string; name: string } | undefined> {
    if (coordinator.createdByUserId === null || coordinator.recoversJobId !== null || coordinator.reviewsJobId !== null) {
      return undefined;
    }
    return this.approverFor(context, coordinator.createdByUserId);
  }

  /** The member with their name if they could approve the change set by hand; otherwise `undefined`. */
  private async approverFor(context: ChangeSetContext, userId: string): Promise<{ id: string; name: string } | undefined> {
    const [member] = await this.db
      .select({ role: workspaceMembers.role, name: users.displayName })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, context.workspaceId), eq(workspaceMembers.userId, userId)))
      .limit(1);
    if (member === undefined) {
      return undefined;
    }
    const membership: WorkspaceMembership = { workspaceId: context.workspaceId, userId, role: member.role };
    if (!mayApproveChangeSet(membership, context.project.membersMayMerge, context.job.createdByUserId)) {
      return undefined;
    }
    return { id: userId, name: member.name };
  }

  /** Re-query the PR state (FR-CHAT-06): the host answers with `prStatus`, the result arrives as `jobUpdated`. */
  async refresh(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<ChangeSet> {
    const context = await this.contextInProject(membership, projectId, jobId);
    const changeSet = context.changeSet;
    if (changeSet === undefined) {
      throw new ConflictException("This job has no change set.");
    }
    if (MERGE_BUSY.includes(changeSet.status)) {
      throw new ConflictException("The merge is running right now; the status is updated afterwards.");
    }
    if (!runnerReady(context.runner)) {
      throw new ConflictException(runnerOfflineText(context.runner));
    }
    await this.pubsub.publish({ type: "hostRefreshChangeSet", hostId: context.runner.hostId, jobId, changeSetId: changeSet.id });
    return viewOrThrow(context, membership);
  }

  /** Merge settings of the project (FR-MERGE-04); readable by all members. */
  async settings(workspaceId: string, projectId: string): Promise<MergeSettings> {
    const project = await requireProject(this.db, workspaceId, projectId);
    return { mergeOrder: project.mergeOrder, mergeMethod: project.mergeMethod, membersMayMerge: project.membersMayMerge, autoMerge: project.autoMerge };
  }

  /** Stores the merge settings (owners and admins, checked in the controller). Aliases must be repositories of the project. */
  async updateSettings(workspaceId: string, projectId: string, request: UpdateMergeSettingsRequest): Promise<MergeSettings> {
    await requireProject(this.db, workspaceId, projectId);
    const known = await this.db.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, projectId));
    const knownAliases = new Set(known.map((row) => row.alias));
    const unknown = request.mergeOrder.find((alias) => !knownAliases.has(alias));
    if (unknown !== undefined) {
      throw new BadRequestException(`The alias "${unknown}" does not belong to this project.`);
    }
    const [row] = await this.db
      .update(projects)
      .set({ mergeOrder: request.mergeOrder, mergeMethod: request.mergeMethod, membersMayMerge: request.membersMayMerge, autoMerge: request.autoMerge })
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .returning();
    if (row === undefined) {
      throw new NotFoundException("Project not found.");
    }
    return { mergeOrder: row.mergeOrder, mergeMethod: row.mergeMethod, membersMayMerge: row.membersMayMerge, autoMerge: row.autoMerge };
  }

  /** The job of a project with a change set; 404 if the job does not belong to this project. */
  private async contextInProject(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<ChangeSetContext> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const context = await loadChangeSetContext(this.db, jobId);
    if (context?.job.projectId !== projectId) {
      throw new NotFoundException("Job not found.");
    }
    return context;
  }

  /** The job if it is on this host's runner and has the given change set. */
  private async contextOfHost(hostId: string, jobId: string, changeSetId: string): Promise<ChangeSetContext | undefined> {
    const context = await loadChangeSetContext(this.db, jobId);
    if (context === undefined || context.runner?.hostId !== hostId || context.changeSet?.id !== changeSetId) {
      return undefined;
    }
    return context;
  }

  /**
   * Without auto-merge: asks for the approval of a change set once it is ready (`approvalStep`). A simple one goes straight
   * to the human; the coordinator only looks at those that need judgement. Asked once (`approvalRequestedAt`) until the
   * change set is no longer ready, e.g. because of a conflict.
   */
  private async requestApproval(context: ChangeSetContext, changeSet: ChangeSetRow, members: readonly JobRepositoryRow[]): Promise<void> {
    if (!isReadyForApproval(members)) {
      if (changeSet.approvalRequestedAt !== null) {
        await this.db.update(changeSets).set({ approvalRequestedAt: null }).where(eq(changeSets.id, changeSet.id));
      }
      return;
    }
    if (changeSet.approvalRequestedAt !== null) {
      return;
    }
    const now = new Date();
    const step = approvalStep({
      members,
      planStatus: await planStatusOfJob(this.db, context.job.id),
      verify: context.verify,
      // The message that started the job carries the same timestamp; it is the task, not a comment on the result.
      humansWrote: (await this.humanMessagesSince(context.job)).some((message) => message.at > context.job.createdAt),
      givenUp: autoMergeGivenUp(changeSet.createdAt, now),
    });
    if (step === "wait") {
      return;
    }
    // Two answers of the host can arrive at the same time: only one of them asks.
    const claimed = await this.db.update(changeSets).set({ approvalRequestedAt: now }).where(and(eq(changeSets.id, changeSet.id), isNull(changeSets.approvalRequestedAt))).returning({ id: changeSets.id });
    if (claimed.length === 0) {
      return;
    }
    // The coordinator run sees the state just reported by the host, not the one from before the query.
    if (step === "human" || !(await this.startReview({ ...context, repositories: [...members] }, { kind: "ready" }))) {
      await this.notifyReady(context, step === "human");
    }
  }

  /** The "ready for approval" notification in the job's thread, mentioning the job's creator (FR-NOTI-01). */
  private async notifyReady(context: ChangeSetContext, green: boolean): Promise<void> {
    const number = String(context.job.number);
    const creator = await this.creatorOf(context.job.createdByUserId);
    const prefix = creator === undefined ? "" : `@${creator.handle} `;
    await this.chat.post({
      projectId: context.project.id,
      threadId: context.job.threadRootMessageId,
      kind: "system",
      body: `${prefix}Change set #${number} is ready for approval${green ? ": no conflict, checks are green" : ""}. Click "Approve and merge" or reply with yes.`,
      mentions: creator === undefined ? [] : [{ kind: "user", id: creator.id, handle: creator.handle }],
      jobId: context.job.id,
    });
  }

  /** The job's creator (for the mention); `undefined` if they no longer exist. */
  private async creatorOf(userId: string | null): Promise<{ id: string; handle: string } | undefined> {
    if (userId === null) {
      return undefined;
    }
    const [row] = await this.db.select({ id: users.id, handle: users.handle }).from(users).where(eq(users.id, userId)).limit(1);
    return row;
  }
}

/** Reason why the change set cannot be approved now; `undefined` if it fits. */
export function approvalBlocker(context: ChangeSetContext): string | undefined {
  const changeSet = context.changeSet;
  if (changeSet?.status !== "open") {
    return `The change set is ${changeSetStatusLabel(changeSet?.status ?? "open")} and cannot be approved.`;
  }
  const members = changeSetMembers(context.repositories);
  if (members.length === 0) {
    return "This change set contains no changes.";
  }
  const withoutPr = members.find((member) => member.prNumber === null);
  if (withoutPr !== undefined) {
    return `This change set cannot be merged by hello-orca: "${withoutPr.alias}" has no pull request. Please merge manually.`;
  }
  const conflict = members.find((member) => member.prState === "conflict" || member.mergeable === false);
  if (conflict !== undefined) {
    return `"${conflict.alias}" has a merge conflict. Start conflict resolution or resolve it manually.`;
  }
  const notOpen = members.find((member) => member.prState !== "open");
  if (notOpen !== undefined) {
    return `"${notOpen.alias}": the pull request is ${prStateLabel(notOpen.prState)}. Please refresh the status.`;
  }
  const unknown = members.find((member) => member.mergeable !== true);
  if (unknown !== undefined) {
    return `The merge status of "${unknown.alias}" is still unknown. Please refresh the status.`;
  }
  return undefined;
}

/** The repositories in merge order as a message part; `undefined` if one has no PR. */
function orderedSpecs(context: ChangeSetContext): MergeRepositorySpec[] | undefined {
  const specs: MergeRepositorySpec[] = [];
  for (const [index, member] of inMergeOrder(changeSetMembers(context.repositories), context.project.mergeOrder).entries()) {
    if (member.prNumber === null || member.pullRequestUrl === null) {
      if (member.pushed) {
        return undefined;
      }
      continue;
    }
    specs.push({ alias: member.alias, prNumber: member.prNumber, url: member.pullRequestUrl, mergeOrder: index });
  }
  return specs;
}

function failed(error: string): AgentOutcome {
  return { ok: false, error };
}

/** Message in the job thread when hello-orca starts the merge by itself. */
function autoMergeStartText(context: ChangeSetContext): string {
  return `Change set #${String(context.job.number)} is merged automatically (project setting). Merge method: ${context.project.mergeMethod}.`;
}

function viewOrThrow(context: ChangeSetContext, membership: WorkspaceMembership): ChangeSet {
  const view = changeSetViewOf(context, membership);
  if (view === null) {
    throw new ConflictException("This job has no change set.");
  }
  return view;
}

function targetOf(context: ChangeSetContext, changeSetId: string, status: string): Record<string, string | number> {
  return { jobId: context.job.id, changeSetId, projectId: context.project.id, number: context.job.number, status };
}

/** Error text of the change set after an update; `null` if everything is fine. */
function errorAfterRefresh(status: ChangeSetRow["status"], members: readonly JobRepositoryRow[]): string | null {
  if (status === "conflict") {
    return `Merge conflict in: ${members.filter((member) => member.prState === "conflict").map((member) => member.alias).join(", ")}`;
  }
  if (status === "closed") {
    return "A pull request was closed without being merged.";
  }
  return null;
}

function repositoryResultText(report: ChangeSetRepositoryReport): string {
  const parts = [prStateLabel(report.prState)];
  if (report.mergeCommitSha !== undefined) {
    parts.push(report.mergeCommitSha.slice(0, 7));
  }
  if (report.error !== undefined) {
    parts.push(report.error);
  }
  return parts.join(" · ");
}

function finalMergeText(number: number, message: MergeResultMessage): string {
  const label = `Change set #${String(number)}`;
  switch (message.status) {
    case "merged":
      return `${label}: fully merged.`;
    case "partially_merged":
      return `${label}: partly merged. GitHub cannot execute merges across several repositories together; please check the remaining pull requests.${message.error === undefined ? "" : ` ${message.error}`}`;
    case "conflict":
      return `${label}: merge conflict, nothing was merged.${message.error === undefined ? "" : ` ${message.error}`}`;
    case "failed":
      return `${label}: merge failed, nothing was merged.${message.error === undefined ? "" : ` ${message.error}`}`;
  }
}
