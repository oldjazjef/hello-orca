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
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { ChatService } from "../chat/chat.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type ChangeSetRow, changeSets, jobRepositories, type JobRepositoryRow, type JobRow, jobs, projectRepositories, projects, users, workspaceMembers } from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { mayApproveChangeSet } from "../jobs/job-permissions.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import {
  AUTO_MERGE_GIVE_UP_REASON,
  type AutoMergeDecision,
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
import { type ReviewTrigger } from "./change-set-review.js";
import { type ChangeSetContext, changeSetViewOf, loadChangeSetContext, planStatusOfJob, type RunnerContext, runnerOfflineText, runnerReady } from "./change-set-loader.js";

/** Zustände, in denen ein Merge-Lauf läuft oder vorbereitet wird; Abfragen und Freigaben sind dann gesperrt. */
const MERGE_BUSY: readonly ChangeSet["status"][] = ["approved", "merging"];
/** Zustände, in denen ein älteres Change Set desselben Pull Requests durch ein neueres ersetzt wird. */
const REPLACEABLE: ChangeSet["status"][] = ["open", "conflict", "failed"];
/**
 * Zustände vor einer Abfrage, in denen der Auto-Merge das Change Set bewertet. `failed` und `partially_merged` fehlen
 * absichtlich: nach einem fehlgeschlagenen Merge versucht hello-orca es nicht von selbst erneut.
 */
const AUTO_MERGE_FROM: readonly ChangeSet["status"][] = ["open", "conflict", "closed"];

/**
 * Change Sets (FR-MERGE-01..04, FR-CHAT-06, FR-NOTI-01): Freigabe und Merge über den Runner des Jobs, Abfrage des
 * PR-Stands, Antworten des Hosts und die Meldungen im Chat. hello-orca speichert keine Repo-Secrets; GitHub-Befehle laufen
 * im Runner des Job-Besitzers (FR-REPO-03).
 */
@Injectable()
export class ChangeSetsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
  ) {}

  /** Nach einem Endergebnis (FR-MERGE-02): Change Set anlegen, wenn ein gepushtes Repository einen PR hat; danach einmal den PR-Stand abfragen. */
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
   * Ein Pull Request hat ein Change Set: Haben frühere Jobs (desselben Plans, Folgeaufträge) auf denselben PR gepusht,
   * ersetzt das Change Set dieses Jobs ihre noch offenen. Freigegebene, laufende oder abgeschlossene bleiben. Liefert die
   * Jobs, deren Change Set entfernt wurde.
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

  /** Stand der PRs vom Host (FR-CHAT-06): Zeilen aktualisieren, Zustand neu bestimmen, bei neuer Bereitschaft benachrichtigen. */
  async applyPrStatus(hostId: string, message: PrStatusMessage): Promise<void> {
    const context = await this.contextOfHost(hostId, message.jobId, message.changeSetId);
    if (context?.changeSet === undefined || MERGE_BUSY.includes(context.changeSet.status)) {
      return;
    }
    const changeSet = context.changeSet;
    const wasReady = isReadyForApproval(changeSetMembers(context.repositories));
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
            // Ein älterer Host meldet keine Checks: der bisherige Stand (oder `null` = unbekannt) bleibt.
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
    // Ohne Auto-Merge entscheidet der Koordinator: er empfiehlt und fragt im Hauptchat. Mit Auto-Merge mergt hello-orca selbst
    // oder hat den Koordinator schon wegen der Blockade gefragt (`noticeAutoMerge`); ein zweites «bereit zur Freigabe»
    // daneben wäre widersprüchlich.
    if (!wasReady && isReadyForApproval(members) && decision === undefined && !context.project.autoMerge && context.job.closedAt === null) {
      if (!(await this.startReview(context, { kind: "ready" }))) {
        await this.notifyReady(context);
      }
    }
    await this.jobs.announce(context.project.id, context.job.id);
  }

  /**
   * Auto-Merge nach einer PR-Abfrage (Projekteinstellung `autoMerge`): bewertet das Change Set, startet bei `merge` den
   * Merge ohne Benutzer und meldet `blocked` einmal im Hauptchat (nur wenn sich der Grund ändert). `undefined`, wenn der
   * Auto-Merge hier nicht gilt (aus, anderer Zustand, Merge läuft schon).
   */
  private async autoMergeAfterRefresh(
    context: ChangeSetContext,
    previous: ChangeSetRow,
    members: readonly JobRepositoryRow[],
    status: ChangeSetRow["status"],
  ): Promise<AutoMergeDecision | undefined> {
    // Ein geschlossener Job (vom Koordinator per `close_job`) wird nicht mehr automatisch gemergt.
    if (!context.project.autoMerge || context.job.closedAt !== null || !AUTO_MERGE_FROM.includes(previous.status) || !AUTO_MERGE_FROM.includes(status)) {
      return undefined;
    }
    const decision = autoMergeDecision(members, await planStatusOfJob(this.db, context.job.id));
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
   * Meldet im Hauptchat, warum hello-orca ein Change Set nicht automatisch mergt. Der Grund wird am Change Set gespeichert und
   * nur gemeldet, wenn er sich ändert (atomar, damit zwei Replikas nicht doppelt melden).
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
    // Konflikt: einmal selbst einen Agenten lösen lassen; dessen Change Set ersetzt dieses und wird wieder automatisch gemergt.
    const resolver = conflict ? await this.jobs.autoResolveConflicts(context.project.id, context.job.id) : undefined;
    // Sonst entscheidet der Koordinator: Er mergt selbst, wenn es vertretbar ist, oder fragt im Hauptchat gezielt nach.
    if (resolver === undefined && (await this.startReview(context, { kind: "blocked", reason }))) {
      return;
    }
    const next =
      resolver === undefined
        ? ""
        : ` hello-orca lässt den Konflikt von @${resolver.agentHandle} lösen (Job #${String(resolver.number)}) und mergt danach automatisch.`;
    await this.chat.post({
      projectId: context.project.id,
      threadId: null, chatId: context.job.chatId,
      kind: "system",
      body: `Change Set #${String(context.job.number)} wird nicht automatisch gemergt: ${reason}.${next}`,
      jobId: context.job.id,
    });
  }

  /**
   * Regelmässige Prüfung des Auto-Merges (vom `AutoMergeWatcher` aufgerufen): offene Change Sets in Projekten mit
   * Auto-Merge, die auf GitHub warten (Checks, Mergeability), werden beim Runner neu abgefragt; nach zwei Stunden seit
   * der Erstellung gibt hello-orca auf und meldet es einmal. Läuft über die Datenbank und ist mit mehreren Replikas harmlos.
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
      const decision = autoMergeDecision(changeSetMembers(context.repositories), await planStatusOfJob(this.db, jobId));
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

  /** Ergebnis eines Merge-Laufs vom Host: Zeilen, Zustand und Audit-Eintrag; der Thread bekommt je Repository und zum Schluss den Stand. */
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
        body: `Merge «${report.alias}»: ${repositoryResultText(report)}`,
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
      const alias = message.repositories.find((report) => report.prState === "conflict")?.alias ?? message.repositories[0]?.alias ?? "ein Repository";
      await this.noticeAutoMerge(context, changeSet, conflictReason(alias), true);
    }
    await this.jobs.announce(context.project.id, context.job.id);
  }

  /** Die Nachricht `mergeChangeSet` für den Host; `undefined`, wenn das Change Set nicht (mehr) gemergt werden soll. */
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

  /** Die Nachricht `refreshChangeSet` für den Host; `undefined`, wenn es keine PRs gibt oder gerade gemergt wird. */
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

  /** Freigabe und Merge (FR-MERGE-03/04): prüft Recht, Zustand und Runner, setzt die Reihenfolge und schickt `mergeChangeSet`. */
  async approveAndMerge(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<ChangeSet> {
    const context = await this.contextInProject(membership, projectId, jobId);
    if (!mayApproveChangeSet(membership, context.project.membersMayMerge, context.job.createdByUserId)) {
      throw new ForbiddenException("Freigeben und Mergen ist nur für Owner, Admins oder den Ersteller des Jobs erlaubt, sofern Mitglieder das dürfen.");
    }
    const changeSet = context.changeSet;
    if (changeSet === undefined) {
      throw new ConflictException("Dieser Job hat kein Change Set.");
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
      `Change Set #${String(context.job.number)} freigegeben von ${approved.approverName ?? "einem Mitglied"}. Merge-Methode: ${context.project.mergeMethod}.`,
    );
    if (!started) {
      throw new ConflictException("Das Change Set hat sich inzwischen geändert; bitte neu laden.");
    }
    return viewOrThrow(await this.contextInProject(membership, projectId, jobId), membership);
  }

  /**
   * Der gemeinsame Teil von Freigabe und Auto-Merge: Zustand `open` → `approved` (mit `approvedBy`, bei Auto-Merge
   * `null`), Merge-Reihenfolge setzen, Meldungen im Job-Thread, dann `merging` und `hostMergeChangeSet` an den Runner.
   * Audit-Eintrag `change_set.approved` nur für Menschen: der Auto-Merge hat keinen Benutzer, den `audit_log` verlangt;
   * er steht im Job-Thread. `false`, wenn das Change Set nicht mehr `open` war (z. B. von einer anderen Replika gestartet).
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
      body: `Merge von Change Set #${String(context.job.number)} startet in dieser Reihenfolge: ${members.map((member) => member.alias).join(" → ")}.`,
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
   * Übergibt die Entscheidung über ein Change Set an den Koordinator (Freigabe-Lauf). `false`, wenn kein Lauf startet
   * (kein Koordinator, schon einer offen); dann meldet der Aufrufer wie bisher selbst.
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
      },
    });
  }

  /**
   * `merge_change_set`: Der Koordinator gibt das Change Set eines Jobs frei. Erlaubt, wenn «Automatisch mergen» an ist
   * oder ein Mensch, der freigeben darf, den Koordinator-Lauf selbst ausgelöst hat (dann zählt die Freigabe als seine).
   * Abgelehnt werden alles, was auch eine Freigabe von Hand verhindert, rote oder laufende Checks und ohne Menschen ein
   * noch laufender Plan.
   */
  async mergeForCoordinator(coordinator: Pick<JobRow, "projectId" | "number" | "coordinator" | "createdByUserId" | "recoversJobId" | "reviewsJobId">, input: MergeChangeSetInput): Promise<AgentOutcome> {
    if (!coordinator.coordinator) {
      return failed("Nur der Koordinator kann Change Sets mergen.");
    }
    const [target] = await this.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.projectId, coordinator.projectId), eq(jobs.number, input.job)))
      .orderBy(desc(jobs.attempt))
      .limit(1);
    const context = target === undefined ? undefined : await loadChangeSetContext(this.db, target.id);
    if (context?.changeSet === undefined) {
      return failed(`Job #${String(input.job)} hat kein Change Set. Ein späterer Versuch oder Schritt auf demselben Branch kann es übernommen haben.`);
    }
    const approver = await this.humanApprover(context, coordinator);
    if (!context.project.autoMerge && approver === undefined) {
      return failed("«Automatisch mergen» ist in diesem Projekt aus. Frag einen Menschen, ob er das Change Set freigibt.");
    }
    const blocker = approvalBlocker(context);
    if (blocker !== undefined) {
      return failed(blocker);
    }
    const members = changeSetMembers(context.repositories);
    const planStatus = context.plan?.status ?? null;
    if (approver === undefined && planStatus === "executing") {
      return failed(`Der Plan von #${String(context.plan?.coordinatorNumber ?? 0)} läuft noch; hello-orca mergt automatisch, sobald er fertig ist.`);
    }
    // Den Plan hat der Koordinator selbst beurteilt; hier zählen nur noch PRs und Checks.
    const decision = autoMergeDecision(members, null);
    if (decision.kind !== "merge") {
      return failed(`Nicht mergebar: ${decision.reason}.`);
    }
    if (!runnerReady(context.runner)) {
      return failed(runnerOfflineText(context.runner));
    }
    const runner = context.runner;
    const reason = input.reason;
    const started = await this.startMerge(context, runner, members, approver?.id ?? null, () =>
      approver === undefined
        ? `Change Set #${String(context.job.number)} vom Koordinator freigegeben (#${String(coordinator.number)}): ${reason} Merge-Methode: ${context.project.mergeMethod}.`
        : `Change Set #${String(context.job.number)} vom Koordinator im Auftrag von ${approver.name} freigegeben (#${String(coordinator.number)}): ${reason} Merge-Methode: ${context.project.mergeMethod}.`,
    );
    if (!started) {
      return failed("Das Change Set hat sich inzwischen geändert (z. B. schon freigegeben).");
    }
    return { ok: true, result: { tool: "merge_change_set", jobNumber: context.job.number } };
  }

  /**
   * Der Mensch, in dessen Auftrag der Koordinator freigeben darf: nur bei einem Lauf, den ein Mensch selbst ausgelöst hat
   * (nicht Fehleranalyse oder Freigabe-Lauf), und nur, wenn dieser Mensch das Change Set auch von Hand freigeben dürfte.
   */
  private async humanApprover(
    context: ChangeSetContext,
    coordinator: Pick<JobRow, "createdByUserId" | "recoversJobId" | "reviewsJobId">,
  ): Promise<{ id: string; name: string } | undefined> {
    if (coordinator.createdByUserId === null || coordinator.recoversJobId !== null || coordinator.reviewsJobId !== null) {
      return undefined;
    }
    const [member] = await this.db
      .select({ role: workspaceMembers.role, name: users.displayName })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, context.workspaceId), eq(workspaceMembers.userId, coordinator.createdByUserId)))
      .limit(1);
    if (member === undefined) {
      return undefined;
    }
    const membership: WorkspaceMembership = { workspaceId: context.workspaceId, userId: coordinator.createdByUserId, role: member.role };
    if (!mayApproveChangeSet(membership, context.project.membersMayMerge, context.job.createdByUserId)) {
      return undefined;
    }
    return { id: coordinator.createdByUserId, name: member.name };
  }

  /** Stand der PRs neu abfragen (FR-CHAT-06): der Host antwortet mit `prStatus`, das Ergebnis kommt als `jobUpdated`. */
  async refresh(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<ChangeSet> {
    const context = await this.contextInProject(membership, projectId, jobId);
    const changeSet = context.changeSet;
    if (changeSet === undefined) {
      throw new ConflictException("Dieser Job hat kein Change Set.");
    }
    if (MERGE_BUSY.includes(changeSet.status)) {
      throw new ConflictException("Der Merge läuft gerade; der Status wird danach aktualisiert.");
    }
    if (!runnerReady(context.runner)) {
      throw new ConflictException(runnerOfflineText(context.runner));
    }
    await this.pubsub.publish({ type: "hostRefreshChangeSet", hostId: context.runner.hostId, jobId, changeSetId: changeSet.id });
    return viewOrThrow(context, membership);
  }

  /** Merge-Einstellungen des Projekts (FR-MERGE-04); für alle Mitglieder lesbar. */
  async settings(workspaceId: string, projectId: string): Promise<MergeSettings> {
    const project = await requireProject(this.db, workspaceId, projectId);
    return { mergeOrder: project.mergeOrder, mergeMethod: project.mergeMethod, membersMayMerge: project.membersMayMerge, autoMerge: project.autoMerge };
  }

  /** Speichert die Merge-Einstellungen (Owner und Admins, im Controller geprüft). Aliasse müssen Repositories des Projekts sein. */
  async updateSettings(workspaceId: string, projectId: string, request: UpdateMergeSettingsRequest): Promise<MergeSettings> {
    await requireProject(this.db, workspaceId, projectId);
    const known = await this.db.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, projectId));
    const knownAliases = new Set(known.map((row) => row.alias));
    const unknown = request.mergeOrder.find((alias) => !knownAliases.has(alias));
    if (unknown !== undefined) {
      throw new BadRequestException(`Der Alias «${unknown}» gehört nicht zu diesem Projekt.`);
    }
    const [row] = await this.db
      .update(projects)
      .set({ mergeOrder: request.mergeOrder, mergeMethod: request.mergeMethod, membersMayMerge: request.membersMayMerge, autoMerge: request.autoMerge })
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .returning();
    if (row === undefined) {
      throw new NotFoundException("Projekt nicht gefunden.");
    }
    return { mergeOrder: row.mergeOrder, mergeMethod: row.mergeMethod, membersMayMerge: row.membersMayMerge, autoMerge: row.autoMerge };
  }

  /** Der Job eines Projekts mit Change Set; 404, wenn der Job nicht zu diesem Projekt gehört. */
  private async contextInProject(membership: WorkspaceMembership, projectId: string, jobId: string): Promise<ChangeSetContext> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const context = await loadChangeSetContext(this.db, jobId);
    if (context?.job.projectId !== projectId) {
      throw new NotFoundException("Job nicht gefunden.");
    }
    return context;
  }

  /** Der Job, wenn er auf dem Runner dieses Hosts liegt und das angegebene Change Set hat. */
  private async contextOfHost(hostId: string, jobId: string, changeSetId: string): Promise<ChangeSetContext | undefined> {
    const context = await loadChangeSetContext(this.db, jobId);
    if (context === undefined || context.runner?.hostId !== hostId || context.changeSet?.id !== changeSetId) {
      return undefined;
    }
    return context;
  }

  /** Die Benachrichtigung „bereit zur Freigabe“ im Hauptkanal, mit Erwähnung des Job-Erstellers (FR-NOTI-01). */
  private async notifyReady(context: ChangeSetContext): Promise<void> {
    const number = String(context.job.number);
    const creator = await this.creatorOf(context.job.createdByUserId);
    const prefix = creator === undefined ? "" : `@${creator.handle} `;
    await this.chat.post({
      projectId: context.project.id,
      threadId: null, chatId: context.job.chatId,
      kind: "system",
      body: `${prefix}Change Set #${number} ist bereit zur Freigabe`,
      mentions: creator === undefined ? [] : [{ kind: "user", id: creator.id, handle: creator.handle }],
      jobId: context.job.id,
    });
  }

  /** Der Ersteller des Jobs (für die Erwähnung); `undefined`, wenn es ihn nicht mehr gibt. */
  private async creatorOf(userId: string | null): Promise<{ id: string; handle: string } | undefined> {
    if (userId === null) {
      return undefined;
    }
    const [row] = await this.db.select({ id: users.id, handle: users.handle }).from(users).where(eq(users.id, userId)).limit(1);
    return row;
  }
}

/** Grund, warum das Change Set jetzt nicht freigegeben werden kann; `undefined`, wenn es passt. */
export function approvalBlocker(context: ChangeSetContext): string | undefined {
  const changeSet = context.changeSet;
  if (changeSet?.status !== "open") {
    return `Das Change Set ist ${changeSetStatusLabel(changeSet?.status ?? "open")} und kann nicht freigegeben werden.`;
  }
  const members = changeSetMembers(context.repositories);
  if (members.length === 0) {
    return "Dieses Change Set enthält keine Änderungen.";
  }
  const withoutPr = members.find((member) => member.prNumber === null);
  if (withoutPr !== undefined) {
    return `Dieses Change Set kann nicht von hello-orca gemergt werden: «${withoutPr.alias}» hat keinen Pull Request. Bitte manuell mergen.`;
  }
  const conflict = members.find((member) => member.prState === "conflict" || member.mergeable === false);
  if (conflict !== undefined) {
    return `«${conflict.alias}» hat einen Merge-Konflikt. Konfliktlösung starten oder manuell lösen.`;
  }
  const notOpen = members.find((member) => member.prState !== "open");
  if (notOpen !== undefined) {
    return `«${notOpen.alias}»: Der Pull Request ist ${prStateLabel(notOpen.prState)}. Bitte Status aktualisieren.`;
  }
  const unknown = members.find((member) => member.mergeable !== true);
  if (unknown !== undefined) {
    return `Der Merge-Status von «${unknown.alias}» ist noch unbekannt. Bitte Status aktualisieren.`;
  }
  return undefined;
}

/** Die Repositories in Merge-Reihenfolge als Nachrichtenteil; `undefined`, wenn eines keinen PR hat. */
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

/** Meldung im Job-Thread, wenn hello-orca den Merge von selbst startet. */
function autoMergeStartText(context: ChangeSetContext): string {
  return `Change Set #${String(context.job.number)} wird automatisch gemergt (Projekteinstellung). Merge-Methode: ${context.project.mergeMethod}.`;
}

function viewOrThrow(context: ChangeSetContext, membership: WorkspaceMembership): ChangeSet {
  const view = changeSetViewOf(context, membership);
  if (view === null) {
    throw new ConflictException("Dieser Job hat kein Change Set.");
  }
  return view;
}

function targetOf(context: ChangeSetContext, changeSetId: string, status: string): Record<string, string | number> {
  return { jobId: context.job.id, changeSetId, projectId: context.project.id, number: context.job.number, status };
}

/** Fehlertext des Change Sets nach einer Aktualisierung; `null`, wenn alles in Ordnung ist. */
function errorAfterRefresh(status: ChangeSetRow["status"], members: readonly JobRepositoryRow[]): string | null {
  if (status === "conflict") {
    return `Merge-Konflikt in: ${members.filter((member) => member.prState === "conflict").map((member) => member.alias).join(", ")}`;
  }
  if (status === "closed") {
    return "Ein Pull Request wurde geschlossen, ohne gemergt zu werden.";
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
  const label = `Change Set #${String(number)}`;
  switch (message.status) {
    case "merged":
      return `${label}: vollständig gemergt.`;
    case "partially_merged":
      return `${label}: teilweise gemergt. GitHub kann Merges über mehrere Repositories nicht gemeinsam ausführen; die übrigen Pull Requests bitte prüfen.${message.error === undefined ? "" : ` ${message.error}`}`;
    case "conflict":
      return `${label}: Merge-Konflikt, nichts wurde gemergt.${message.error === undefined ? "" : ` ${message.error}`}`;
    case "failed":
      return `${label}: Merge fehlgeschlagen, nichts wurde gemergt.${message.error === undefined ? "" : ` ${message.error}`}`;
  }
}
