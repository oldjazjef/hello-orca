import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type AgentOutcome,
  type AgentRequestMessage,
  type AgentResponseMessage,
  type JobStatus,
  type ClosePlanInput,
  type CloseJobInput,
  instructionWithTitle,
  type MemoryWriteInput,
  type MergeChangeSetInput,
  REQUEST_JOB_MAX_DEPTH,
  REQUEST_JOB_MAX_PER_JOB,
  type RequestJobInput,
  type ReleaseJobInput,
  type RetryJobInput,
} from "@orca/protocol";
import { and, asc, count, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { agentRequests, type AgentRequestRow, changeSets, type ChatMessageRow, jobDependencies, type JobRow, jobs, planTasks, plans, projectRepositories, runners } from "../db/schema.js";
import { ChangeSetsService } from "../change-sets/change-sets.service.js";
import { HarnessService } from "../harness/harness.service.js";
import { JobsService } from "../jobs/jobs.service.js";
import { resolveTarget } from "./coordinator.js";
import { planMessageIds } from "./plan-progress.service.js";
import { type ActionEffects, PlansService } from "./plans.service.js";

/** Status, in denen ein Job Werkzeuge aufrufen darf (wie in `AgentToolsService`). */
const LIVE_STATUSES: readonly JobStatus[] = ["running", "waiting_for_input"];

/** Ein Job, dessen Runner auf dem anfragenden Host liegt; für `request_job` und `propose_plan`. */
interface OwnedJob {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  readonly status: JobStatus;
  readonly agentId: string | null;
  readonly agentHandle: string;
  readonly threadRootMessageId: string;
  readonly chatId: string | null;
  readonly createdByUserId: string | null;
  readonly coordinator: boolean;
  readonly requestDepth: number;
  readonly branch: string;
  readonly recoversJobId: string | null;
  readonly reviewsJobId: string | null;
}

/**
 * Die Werkzeuge `request_job` (FR-MCP-04), `propose_plan` (FR-KOOR-03), `retry_job`, `release_job`, `close_job` und
 * `close_plan` (Fehlerbehandlung und Aufräumen). Der Host leitet sie wie die übrigen
 * Werkzeuge weiter, der Server führt sie hier aus. Dedupliziert wird über (Job, Anfrage) wie bei `AgentToolsService`.
 */
@Injectable()
export class CoordinatorToolsService {
  private readonly logger = new Logger("CoordinatorTools");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly plans: PlansService,
    private readonly changeSets: ChangeSetsService,
    private readonly harness: HarnessService,
  ) {}

  /** Verarbeitet einen der beiden Werkzeugaufrufe; die Antwort geht sofort an den Host. */
  async handle(hostId: string, request: AgentRequestMessage): Promise<AgentResponseMessage> {
    const job = await this.ownedJob(hostId, request.jobId);
    if (job === undefined) {
      return reply(request.jobId, request.requestId, failure("Der Job ist auf diesem Host nicht aktiv."));
    }
    const stored = await this.storedOutcome(job.id, request.requestId);
    if (stored !== undefined) {
      return reply(job.id, request.requestId, stored);
    }
    if (!LIVE_STATUSES.includes(job.status)) {
      return reply(job.id, request.requestId, failure(`Der Job läuft nicht mehr (Status: ${job.status}).`));
    }
    const call = request.call;
    if (call.tool === "merge_change_set") {
      return reply(job.id, request.requestId, await this.mergeChangeSet(job, request.requestId, call.input));
    }
    if (call.tool === "memory_write") {
      return reply(job.id, request.requestId, await this.memoryWrite(job, call.input));
    }
    try {
      const outcome = await this.db.transaction(async (tx): Promise<ActionEffects | undefined> => {
        if (!(await this.claim(tx, job.id, request.requestId, call.tool))) {
          return undefined;
        }
        const effects = await this.dispatch(tx, job, request);
        await this.complete(tx, job.id, request.requestId, effects.outcome);
        return effects;
      });
      if (outcome === undefined) {
        return reply(job.id, request.requestId, await this.storedOutcome(job.id, request.requestId));
      }
      await this.plans.announce(outcome);
      await this.jobs.afterCoordinatorClose(outcome.projectId, outcome.cancelledJobIds ?? []);
      return reply(job.id, request.requestId, outcome.outcome);
    } catch (error: unknown) {
      this.logger.error(`Werkzeug ${call.tool} fehlgeschlagen: ${errorText(error)}`);
      return reply(job.id, request.requestId, failure("Der hello-orca-Server konnte den Aufruf nicht ausführen. Bitte erneut versuchen."));
    }
  }

  /**
   * `merge_change_set` läuft ausserhalb der Transaktion der übrigen Werkzeuge: Der Merge selbst schreibt in eigenen
   * Transaktionen und schickt den Befehl an den Runner. Der Aufruf wird vorher beansprucht, damit eine Wiederholung
   * derselben Anfrage nicht zweimal mergt.
   */
  private async mergeChangeSet(job: OwnedJob, requestId: string, input: MergeChangeSetInput): Promise<AgentOutcome | undefined> {
    try {
      const claimed = await this.db.transaction(async (tx) => this.claim(tx, job.id, requestId, "merge_change_set"));
      if (!claimed) {
        return await this.storedOutcome(job.id, requestId);
      }
      const outcome = await this.changeSets.mergeForCoordinator(job, input);
      await this.db.transaction(async (tx) => this.complete(tx, job.id, requestId, outcome));
      return outcome;
    } catch (error: unknown) {
      this.logger.error(`Werkzeug merge_change_set fehlgeschlagen: ${errorText(error)}`);
      return failure("Der hello-orca-Server konnte den Aufruf nicht ausführen. Bitte erneut versuchen.");
    }
  }

  /**
   * `memory_write`: Der Koordinator ersetzt das Projektgedächtnis (Plugin «Projektgedächtnis»). Ein Überschreiben mit
   * demselben Text ist harmlos, darum braucht es keine Deduplizierung.
   */
  private async memoryWrite(job: OwnedJob, input: MemoryWriteInput): Promise<AgentOutcome> {
    if (!job.coordinator) {
      return failure("Nur der Koordinator pflegt das Projektgedächtnis.");
    }
    try {
      if (!(await this.harness.memoryEnabled(job.projectId))) {
        return failure("Das Plugin «Projektgedächtnis» ist in diesem Projekt ausgeschaltet.");
      }
      await this.harness.writeMemory(job.projectId, input.text.trim(), job.createdByUserId);
      return { ok: true, result: { tool: "memory_write", chars: input.text.trim().length } };
    } catch (error: unknown) {
      this.logger.error(`Werkzeug memory_write fehlgeschlagen: ${errorText(error)}`);
      return failure("Der hello-orca-Server konnte den Aufruf nicht ausführen. Bitte erneut versuchen.");
    }
  }

  private async dispatch(tx: Transaction, job: OwnedJob, request: AgentRequestMessage): Promise<ActionEffects> {
    const call = request.call;
    switch (call.tool) {
      case "request_job":
        return this.requestJob(tx, job, call.input);
      case "propose_plan":
        if (job.recoversJobId !== null) {
          return { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [], outcome: failure("In der Fehleranalyse schlägst du keinen Plan vor. Nutze retry_job.") };
        }
        return this.plans.propose(tx, job, call.input);
      case "retry_job":
        return this.retryJob(tx, job, call.input);
      case "release_job":
        return this.releaseJob(tx, job, call.input);
      case "close_job":
        return this.closeJob(tx, job, call.input);
      case "close_plan":
        return this.closePlan(tx, job, call.input);
      default:
        return { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [], outcome: failure("Dieses Werkzeug ist hier nicht verfügbar.") };
    }
  }

  /**
   * `request_job`: legt einen Job für ein anderes Team an (FR-MCP-04). Er gehört dem Ersteller des auftraggebenden Jobs,
   * wird im Hauptkanal als „Auftrag von @agent“ angekündigt und ist mit dem Auftraggeber verknüpft. Höchstens
   * `REQUEST_JOB_MAX_PER_JOB` Aufträge je Job und `REQUEST_JOB_MAX_DEPTH` Stufen.
   */
  private async requestJob(tx: Transaction, job: OwnedJob, input: RequestJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, updatedMessageIds: [], jobIds: [] };
    const depth = job.requestDepth + 1;
    if (depth > REQUEST_JOB_MAX_DEPTH) {
      return { ...base, notes: [], outcome: failure(`Die Kette der Aufträge ist zu tief: Höchstens ${String(REQUEST_JOB_MAX_DEPTH)} Stufen sind erlaubt.`) };
    }
    const [requested] = await tx.select({ value: count() }).from(jobs).where(eq(jobs.requestedByJobId, job.id));
    if ((requested?.value ?? 0) >= REQUEST_JOB_MAX_PER_JOB) {
      return { ...base, notes: [], outcome: failure(`Dieser Job hat schon ${String(REQUEST_JOB_MAX_PER_JOB)} Aufträge gestellt; mehr sind nicht erlaubt.`) };
    }
    const target = await resolveTarget(tx, job.projectId, input.target);
    if (target === undefined) {
      return { ...base, notes: [], outcome: failure(`Unbekanntes Ziel @${input.target}. Nur Teams und Agents des Projekts sind möglich.`) };
    }
    const known = (await tx.select({ alias: projectRepositories.alias }).from(projectRepositories).where(eq(projectRepositories.projectId, job.projectId))).map(
      (row) => row.alias,
    );
    const unknown = (input.repositories ?? []).find((alias) => !known.includes(alias));
    if (unknown !== undefined) {
      return { ...base, notes: [], outcome: failure(`Unbekanntes Repository «${unknown}».`) };
    }
    const aliases = input.repositories !== undefined && input.repositories.length > 0 ? input.repositories : await this.jobs.repositoryAliasesFor(tx, job.projectId, target.agent);
    const instruction = instructionWithTitle(input);
    const root = await this.chat.insert(tx, {
      projectId: job.projectId,
      threadId: null, chatId: job.chatId,
      kind: "agent",
      authorAgentId: job.agentId ?? undefined,
      body: `Auftrag von @${job.agentHandle}: ${instruction}`,
    });
    const created = await this.jobs.insertJob(tx, {
      projectId: job.projectId,
      agent: target.agent,
      team: target.team,
      instruction,
      repositoryAliases: aliases,
      createdByUserId: job.createdByUserId,
      threadRoot: root,
      requestedByJobId: job.id,
      requestDepth: depth,
      dependsOn: input.dependsOnCurrent ? [job.id] : [],
      // Baut der Auftrag auf diesem Job auf, landet er im selben Branch und damit im selben Pull Request.
      ...(input.dependsOnCurrent ? { branch: job.branch } : {}),
    });
    return {
      projectId: job.projectId,
      notes: [root],
      updatedMessageIds: [],
      jobIds: [created.id],
      outcome: { ok: true, result: { tool: "request_job", jobId: created.id, jobNumber: created.number } },
    };
  }

  /**
   * `retry_job`: Der Koordinator startet einen fehlgeschlagenen oder abgebrochenen Job neu, optional mit angepasstem
   * Auftrag oder an ein anderes Ziel. Wer auf den alten Job wartet, wartet danach auf den neuen (`createRetry`). Ein Job
   * bekommt nur einen neuen Versuch; eine Fehleranalyse darf nur einmal neu starten.
   */
  private async retryJob(tx: Transaction, job: OwnedJob, input: RetryJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Nur der Koordinator kann Jobs neu starten.") };
    }
    const [origin] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, job.projectId), eq(jobs.number, input.job)))
      .orderBy(desc(jobs.attempt))
      .limit(1)
      .for("update");
    if (origin === undefined) {
      return { ...base, outcome: failure(`Job #${String(input.job)} gibt es in diesem Projekt nicht.`) };
    }
    if (origin.coordinator) {
      return { ...base, outcome: failure("Ein Koordinator-Lauf wird nicht neu gestartet.") };
    }
    if (origin.status !== "failed" && origin.status !== "cancelled") {
      return { ...base, outcome: failure(`Job #${String(origin.number)} ist nicht fehlgeschlagen (Status: ${origin.status}).`) };
    }
    const [newer] = await tx.select({ attempt: jobs.attempt }).from(jobs).where(eq(jobs.retryOfJobId, origin.id)).limit(1);
    if (newer !== undefined) {
      return { ...base, outcome: failure(`Für #${String(origin.number)} läuft schon Versuch ${String(newer.attempt)}.`) };
    }
    if (job.recoversJobId !== null) {
      const [done] = await tx
        .select({ value: count() })
        .from(jobs)
        .where(and(eq(jobs.requestedByJobId, job.id), isNotNull(jobs.retryOfJobId)));
      if ((done?.value ?? 0) > 0) {
        return { ...base, outcome: failure("Diese Fehleranalyse hat schon einen neuen Versuch gestartet.") };
      }
    }
    const target = input.target === undefined ? undefined : await resolveTarget(tx, job.projectId, input.target);
    if (input.target !== undefined && target === undefined) {
      return { ...base, outcome: failure(`Unbekanntes Ziel @${input.target}. Nur Teams und Agents des Projekts sind möglich.`) };
    }
    const created = await this.jobs.createRetry(tx, origin, {
      createdByUserId: origin.createdByUserId,
      instruction: input.instruction,
      target,
      requestedByJobId: job.id,
    });
    return {
      projectId: job.projectId,
      notes: created.notes,
      updatedMessageIds: created.updatedMessageIds,
      jobIds: [created.job.id],
      outcome: { ok: true, result: { tool: "retry_job", jobId: created.job.id, jobNumber: created.job.number } },
    };
  }

  /**
   * `release_job`: Ein wartender Job hängt an einem fehlgeschlagenen Vorgänger, dessen Arbeit ein anderer Job erledigt hat.
   * Die Abhängigkeit wird gelöst und optional auf diesen Job umgestellt; im Thread des Jobs steht ein Hinweis. Ein
   * erfolgreicher Vorgänger bleibt (seine Arbeit steckt schon im Branch).
   */
  private async releaseJob(tx: Transaction, job: OwnedJob, input: ReleaseJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Nur der Koordinator kann wartende Jobs freigeben.") };
    }
    const waiting = await this.latestByNumber(tx, job.projectId, input.job);
    if (waiting === undefined) {
      return { ...base, outcome: failure(`Job #${String(input.job)} gibt es in diesem Projekt nicht.`) };
    }
    if (waiting.status !== "queued") {
      return { ...base, outcome: failure(`Job #${String(waiting.number)} wartet nicht (Status: ${waiting.status}).`) };
    }
    const predecessors = await tx
      .select({ id: jobs.id, number: jobs.number, status: jobs.status })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(eq(jobDependencies.jobId, waiting.id))
      .orderBy(asc(jobs.number));
    const released = predecessors.filter((row) =>
      input.from === undefined ? row.status === "failed" || row.status === "cancelled" : row.number === input.from && row.status !== "succeeded",
    );
    let replacement: JobRow | undefined;
    if (input.replaceWith !== undefined) {
      replacement = await this.latestByNumber(tx, job.projectId, input.replaceWith);
      if (replacement === undefined) {
        return { ...base, outcome: failure(`Job #${String(input.replaceWith)} gibt es in diesem Projekt nicht.`) };
      }
      if (replacement.id === waiting.id || replacement.coordinator) {
        return { ...base, outcome: failure(`Job #${String(replacement.number)} kann nicht der Ersatz sein.`) };
      }
    }
    if (released.length === 0 && replacement === undefined) {
      const which = input.from === undefined ? "einen fehlgeschlagenen Vorgänger" : `#${String(input.from)} (oder der ist schon erfolgreich)`;
      return { ...base, outcome: failure(`Job #${String(waiting.number)} wartet nicht auf ${which}.`) };
    }
    if (released.length > 0) {
      await tx.delete(jobDependencies).where(and(eq(jobDependencies.jobId, waiting.id), inArray(jobDependencies.dependsOnJobId, released.map((row) => row.id))));
    }
    if (replacement !== undefined) {
      await tx.insert(jobDependencies).values({ jobId: waiting.id, dependsOnJobId: replacement.id }).onConflictDoNothing();
    }
    // Der Grund der Wartezeit ist neu zu bestimmen; der Scheduler setzt ihn beim nächsten Durchlauf.
    await tx.update(jobs).set({ queueReason: null }).where(eq(jobs.id, waiting.id));
    const parts: string[] = [];
    if (released.length > 0) {
      parts.push(`wartet nicht mehr auf ${released.map((row) => `#${String(row.number)}`).join(", ")}`);
    }
    if (replacement !== undefined) {
      parts.push(`baut auf #${String(replacement.number)} auf`);
    }
    const note = await this.chat.insert(tx, {
      projectId: job.projectId,
      threadId: waiting.threadRootMessageId,
      kind: "system",
      body: `Job #${String(waiting.number)} ${parts.join(" und ")} (vom Koordinator umgestellt).`,
    });
    const remaining = await tx
      .select({ number: jobs.number })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(and(eq(jobDependencies.jobId, waiting.id), inArray(jobs.status, ["queued", "assigned", "running", "waiting_for_input", "failed", "cancelled"])))
      .orderBy(asc(jobs.number));
    return {
      projectId: job.projectId,
      notes: [note],
      updatedMessageIds: [],
      jobIds: [waiting.id],
      outcome: { ok: true, result: { tool: "release_job", jobNumber: waiting.number, waitingFor: remaining.map((row) => row.number) } },
    };
  }

  /**
   * `close_job`: Der Koordinator schliesst einen Job, dessen Arbeit erledigt, ersetzt oder nicht mehr nötig ist, ohne ihn
   * neu zu starten. Laufende und wartende Jobs werden abgebrochen. Ein erfolgreicher Job lässt sich nur schliessen, wenn
   * sein Change Set noch offen ist (z. B. Konflikt); während eines Merges nicht. Wer auf den Job wartet, bleibt blockiert
   * und steht im Ergebnis, damit der Koordinator ihn freigibt oder ebenfalls schliesst.
   */
  private async closeJob(tx: Transaction, job: OwnedJob, input: CloseJobInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Nur der Koordinator kann Jobs schliessen.") };
    }
    const target = await this.latestByNumber(tx, job.projectId, input.job);
    if (target === undefined) {
      return { ...base, outcome: failure(`Job #${String(input.job)} gibt es in diesem Projekt nicht.`) };
    }
    const problem = await this.closeProblem(tx, job, target);
    if (problem !== undefined) {
      return { ...base, outcome: failure(problem) };
    }
    const closed = await this.jobs.closeForCoordinator(tx, target, { reason: input.reason, coordinatorNumber: job.number, now: new Date() });
    const blocked = await tx
      .select({ number: jobs.number })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.jobId))
      .where(and(eq(jobDependencies.dependsOnJobId, target.id), eq(jobs.status, "queued")))
      .orderBy(asc(jobs.number));
    return {
      projectId: job.projectId,
      notes: [closed.note],
      updatedMessageIds: [],
      jobIds: [target.id],
      cancelledJobIds: closed.cancelled ? [target.id] : [],
      outcome: { ok: true, result: { tool: "close_job", jobNumber: target.number, cancelled: closed.cancelled, blockedJobs: blocked.map((row) => row.number) } },
    };
  }

  /** Warum `close_job` diesen Job nicht schliesst; `undefined`, wenn nichts dagegen spricht. */
  private async closeProblem(tx: Transaction, job: OwnedJob, target: JobRow): Promise<string | undefined> {
    const label = `Job #${String(target.number)}`;
    if (target.id === job.id) {
      return "Deinen eigenen Lauf schliesst du nicht; er endet mit deiner Antwort.";
    }
    if (target.coordinator) {
      return `${label} ist ein Koordinator-Lauf; den schliesst du nicht.`;
    }
    if (target.closedAt !== null) {
      return `${label} ist schon geschlossen.`;
    }
    if (target.status !== "succeeded") {
      return undefined;
    }
    const [changeSet] = await tx.select({ status: changeSets.status }).from(changeSets).where(eq(changeSets.jobId, target.id)).limit(1);
    if (changeSet === undefined || changeSet.status === "merged") {
      return `${label} ist erfolgreich und hat nichts Offenes; da gibt es nichts zu schliessen.`;
    }
    if (changeSet.status === "approved" || changeSet.status === "merging") {
      return `Das Change Set von ${label} wird gerade gemergt.`;
    }
    return undefined;
  }

  /**
   * `close_plan`: Der Koordinator schliesst einen Plan, dessen Arbeit anders erledigt oder überholt ist. Teilaufgaben,
   * die noch laufen oder warten, sowie fehlgeschlagene und abgebrochene werden geschlossen (laufende dabei abgebrochen);
   * erfolgreiche bleiben, wie sie sind. Ein noch nicht freigegebener Plan gilt danach als abgelehnt, sonst als fertig.
   */
  private async closePlan(tx: Transaction, job: OwnedJob, input: ClosePlanInput): Promise<ActionEffects> {
    const base = { projectId: job.projectId, notes: [], updatedMessageIds: [], jobIds: [] };
    if (!job.coordinator) {
      return { ...base, outcome: failure("Nur der Koordinator kann Pläne schliessen.") };
    }
    const proposer = await this.latestByNumber(tx, job.projectId, input.plan);
    const [plan] =
      proposer === undefined
        ? []
        : await tx
            .select()
            .from(plans)
            .where(and(eq(plans.projectId, job.projectId), eq(plans.coordinatorJobId, proposer.id)))
            .for("update")
            .limit(1);
    if (plan === undefined) {
      return { ...base, outcome: failure(`Zu #${String(input.plan)} gibt es keinen Plan. Gib die Nummer des Koordinator-Jobs an, der den Plan vorgeschlagen hat.`) };
    }
    if (plan.closedAt !== null) {
      return { ...base, outcome: failure(`Der Plan von #${String(input.plan)} ist schon geschlossen.`) };
    }
    if (plan.status === "done" || plan.status === "rejected") {
      return { ...base, outcome: failure(`Der Plan von #${String(input.plan)} ist schon abgeschlossen (${plan.status === "done" ? "fertig" : "abgelehnt"}).`) };
    }
    const now = new Date();
    // Zuerst der Plan: Abgebrochene Teilaufgaben sollen ihn danach nicht mehr als fehlgeschlagen melden.
    await tx
      .update(plans)
      .set({ status: plan.status === "proposed" ? "rejected" : "done", closedAt: now, closeReason: input.reason })
      .where(eq(plans.id, plan.id));
    const taskJobs = await tx
      .select({ job: jobs })
      .from(planTasks)
      .innerJoin(jobs, eq(jobs.id, planTasks.jobId))
      .where(eq(planTasks.planId, plan.id))
      .orderBy(asc(jobs.number));
    const notes: ChatMessageRow[] = [];
    const closedIds: string[] = [];
    const cancelledIds: string[] = [];
    const closedNumbers: number[] = [];
    for (const { job: task } of taskJobs) {
      if (task.closedAt !== null || task.status === "succeeded") {
        continue;
      }
      const closed = await this.jobs.closeForCoordinator(tx, task, { reason: `Plan geschlossen: ${input.reason}`, coordinatorNumber: job.number, now });
      notes.push(closed.note);
      closedIds.push(task.id);
      closedNumbers.push(task.number);
      if (closed.cancelled) {
        cancelledIds.push(task.id);
      }
    }
    const closedText = closedNumbers.length === 0 ? "" : ` Geschlossen: ${closedNumbers.map((number) => `#${String(number)}`).join(", ")}.`;
    if (proposer !== undefined) {
      notes.push(
        await this.chat.insert(tx, {
          projectId: job.projectId,
          threadId: proposer.threadRootMessageId,
          kind: "system",
          body: `Plan vom Koordinator (#${String(job.number)}) geschlossen: ${input.reason}${closedText}`,
        }),
      );
    }
    return {
      projectId: job.projectId,
      notes,
      updatedMessageIds: planMessageIds(plan),
      jobIds: closedIds,
      cancelledJobIds: cancelledIds,
      outcome: { ok: true, result: { tool: "close_plan", plan: input.plan, closedJobs: closedNumbers } },
    };
  }

  /** Der neueste Versuch eines Jobs mit dieser Nummer. */
  private async latestByNumber(tx: Transaction, projectId: string, number: number): Promise<JobRow | undefined> {
    const [row] = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.number, number)))
      .orderBy(desc(jobs.attempt))
      .limit(1);
    return row;
  }

  /** Legt die Anfrage an; `false`, wenn sie schon existiert (Wiederholung). */
  private async claim(tx: Transaction, jobId: string, requestId: string, tool: AgentRequestRow["tool"]): Promise<boolean> {
    const rows = await tx
      .insert(agentRequests)
      .values({ jobId, requestId, tool })
      .onConflictDoNothing({ target: [agentRequests.jobId, agentRequests.requestId] })
      .returning({ requestId: agentRequests.requestId });
    return rows.length > 0;
  }

  private async complete(tx: Transaction, jobId: string, requestId: string, outcome: AgentOutcome): Promise<void> {
    await tx.update(agentRequests).set({ outcome, completedAt: new Date() }).where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, requestId)));
  }

  private async storedOutcome(jobId: string, requestId: string): Promise<AgentOutcome | undefined> {
    const [row] = await this.db
      .select({ outcome: agentRequests.outcome })
      .from(agentRequests)
      .where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, requestId)))
      .limit(1);
    return row?.outcome ?? undefined;
  }

  /** Der Job, wenn sein Runner auf diesem Host liegt; sonst `undefined`. */
  private async ownedJob(hostId: string, jobId: string): Promise<OwnedJob | undefined> {
    const [row] = await this.db
      .select({ job: jobs })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.id, jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    const job = row.job;
    return {
      id: job.id,
      projectId: job.projectId,
      number: job.number,
      status: job.status,
      agentId: job.agentId,
      agentHandle: job.agentHandle,
      threadRootMessageId: job.threadRootMessageId,
      chatId: job.chatId,
      createdByUserId: job.createdByUserId,
      coordinator: job.coordinator,
      requestDepth: job.requestDepth,
      branch: job.branch,
      recoversJobId: job.recoversJobId,
      reviewsJobId: job.reviewsJobId,
    };
  }
}

function reply(jobId: string, requestId: string, outcome: AgentOutcome | undefined): AgentResponseMessage {
  if (outcome === undefined) {
    return { type: "agentResponse", jobId, requestId, outcome: failure("Der Aufruf ist noch nicht beantwortet.") };
  }
  return { type: "agentResponse", jobId, requestId, outcome };
}

function failure(error: string): AgentOutcome {
  return { ok: false, error };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
