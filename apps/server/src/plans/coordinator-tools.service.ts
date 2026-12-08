import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type AgentOutcome,
  type AgentRequestMessage,
  type AgentResponseMessage,
  type JobStatus,
  instructionWithTitle,
  REQUEST_JOB_MAX_DEPTH,
  REQUEST_JOB_MAX_PER_JOB,
  type RequestJobInput,
} from "@orca/protocol";
import { and, count, eq } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { agentRequests, type AgentRequestRow, jobs, projectRepositories, runners } from "../db/schema.js";
import { JobsService } from "../jobs/jobs.service.js";
import { resolveTarget } from "./coordinator.js";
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
  readonly createdByUserId: string | null;
  readonly coordinator: boolean;
  readonly requestDepth: number;
  readonly branch: string;
}

/**
 * Die Werkzeuge `request_job` (FR-MCP-04) und `propose_plan` (FR-KOOR-03). Der Host leitet sie wie die übrigen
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
      return reply(job.id, request.requestId, outcome.outcome);
    } catch (error: unknown) {
      this.logger.error(`Werkzeug ${call.tool} fehlgeschlagen: ${errorText(error)}`);
      return reply(job.id, request.requestId, failure("Der Orca-Server konnte den Aufruf nicht ausführen. Bitte erneut versuchen."));
    }
  }

  private async dispatch(tx: Transaction, job: OwnedJob, request: AgentRequestMessage): Promise<ActionEffects> {
    const call = request.call;
    switch (call.tool) {
      case "request_job":
        return this.requestJob(tx, job, call.input);
      case "propose_plan":
        return this.plans.propose(tx, job, call.input);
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
      threadId: null,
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
      createdByUserId: job.createdByUserId,
      coordinator: job.coordinator,
      requestDepth: job.requestDepth,
      branch: job.branch,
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
