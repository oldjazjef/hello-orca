import { Inject, Injectable } from "@nestjs/common";
import { type JobStatus } from "@orca/protocol";
import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { hosts, type JobRow, jobDependencies, jobs, projects, runners, users } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { hostHasCapability, loginBlock, loginExpired, policyAllows, reasonFor, type SchedulingRunner } from "./scheduling.js";

/** Obergrenze für Jobs, die ein Durchlauf anfasst; Rest folgt beim nächsten Auslöser. */
const PASS_LIMIT = 50;
const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];

/** Kapazität eines Runners: Projekt-Einstellung, begrenzt durch die Obergrenze der Instanz (mindestens 1). */
export function runnerCapacity(projectMaxParallelJobs: number | undefined, instanceMax: number): number {
  return Math.max(1, Math.min(projectMaxParallelJobs ?? instanceMax, instanceMax));
}

/**
 * Plätze je Runner für Koordinator-Läufe, zusätzlich zu den parallelen Jobs des Projekts. Koordinator-Läufe ändern keine
 * Dateien und sind kurz; eine Frage wie «Sind alle Jobs durch?» soll nicht warten, bis ein Arbeitsjob fertig ist.
 */
export const COORDINATOR_SLOTS_PER_RUNNER = 2;

/** Eine Zuweisung, die nach dem Commit an den Host geht. */
export interface Assignment {
  readonly jobId: string;
  readonly hostId: string;
}

interface PassOutcome {
  readonly scanned: number;
  readonly assignments: Assignment[];
  /** Job-Status-Nachrichten nach dem Commit (Warte-Grund, Zuweisung). */
  readonly notices: { readonly job: JobRow; readonly body: string }[];
}

/**
 * Scheduling (FR-JOB-03/04): Ordnet wartende Jobs eines Projekts passenden Runnern zu.
 *
 * Ein Durchlauf läuft in einer Transaktion. Die wartenden Jobs werden mit `FOR UPDATE SKIP LOCKED` gesperrt, die
 * Runner des Projekts mit `FOR UPDATE`, damit zwei Replikas die Kapazität eines Runners nicht doppelt belegen.
 * Nachrichten und Zuweisungen gehen erst nach dem Commit hinaus; `hostAssignJob` läuft über Pub/Sub, weil der Socket
 * des Hosts an einer bestimmten Replika hängt.
 */
@Injectable()
export class JobScheduler {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
  ) {}

  /** Plant die wartenden Jobs des Projekts ein. Wird nach jedem Auslöser aufgerufen (Schedule-Trigger, siehe Modul). */
  async schedule(projectId: string): Promise<void> {
    for (;;) {
      const outcome = await this.db.transaction((tx) => this.pass(tx, projectId));
      for (const notice of outcome.notices) {
        await this.chat.post({ projectId, threadId: notice.job.threadRootMessageId, kind: "job_status", body: notice.body, jobId: notice.job.id });
        await this.pubsub.publish({ type: "jobUpdated", projectId, jobId: notice.job.id });
      }
      for (const assignment of outcome.assignments) {
        await this.pubsub.publish({ type: "jobUpdated", projectId, jobId: assignment.jobId });
        await this.pubsub.publish({ type: "hostAssignJob", hostId: assignment.hostId, jobId: assignment.jobId });
      }
      // Ein voller Durchlauf mit Zuweisungen kann weitere wartende Jobs übrig lassen: nochmal.
      if (outcome.scanned < PASS_LIMIT || outcome.assignments.length === 0) {
        return;
      }
    }
  }

  /** Ein Durchlauf: wartende Jobs den Runnern zuweisen oder den Grund der Wartezeit festhalten. */
  private async pass(tx: Transaction, projectId: string): Promise<PassOutcome> {
    const queued = await tx
      .select()
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.status, "queued")))
      .orderBy(desc(jobs.priority), asc(jobs.number))
      .limit(PASS_LIMIT)
      .for("update", { skipLocked: true });
    if (queued.length === 0) {
      return { scanned: 0, assignments: [], notices: [] };
    }
    // Abhängigkeiten (FR-JOB-12): Ein Job wartet, bis alle Vorgänger erfolgreich sind; ein fehlgeschlagener Vorgänger
    // hält ihn dauerhaft in der Queue, bis der Vorgänger neu gestartet oder der Job umverteilt wird.
    const blockers = await tx
      .select({ jobId: jobDependencies.jobId, number: jobs.number, status: jobs.status })
      .from(jobDependencies)
      .innerJoin(jobs, eq(jobs.id, jobDependencies.dependsOnJobId))
      .where(inArray(jobDependencies.jobId, queued.map((job) => job.id)))
      .orderBy(asc(jobs.number));
    const candidates = await tx
      .select({
        runner: runners,
        hostName: hosts.name,
        hostStatus: hosts.status,
        hostCapabilities: hosts.capabilities,
        hostLogins: hosts.agentLogins,
        ownerName: users.displayName,
      })
      .from(runners)
      .innerJoin(hosts, eq(hosts.id, runners.hostId))
      .innerJoin(users, eq(users.id, runners.ownerUserId))
      .where(and(eq(runners.projectId, projectId), eq(runners.state, "running"), isNull(hosts.revokedAt)))
      .orderBy(asc(runners.createdAt), asc(runners.id))
      .for("update", { of: runners });
    const busy = await tx
      .select({ runnerId: jobs.runnerId, coordinator: jobs.coordinator, active: count() })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), inArray(jobs.status, ACTIVE_JOB_STATUSES)))
      .groupBy(jobs.runnerId, jobs.coordinator);

    // Nur Hosts, die online sind (nicht pausiert, nicht offline) kommen in Frage.
    const available: SchedulingRunner[] = candidates
      .filter((candidate) => candidate.hostStatus === "online")
      .map((candidate) => ({
        id: candidate.runner.id,
        hostId: candidate.runner.hostId,
        hostName: candidate.hostName,
        ownerUserId: candidate.runner.ownerUserId,
        ownerName: candidate.ownerName,
        policy: candidate.runner.policy,
        capabilities: candidate.hostCapabilities,
        logins: candidate.hostLogins,
      }));
    // Arbeitsjobs und Koordinator-Läufe zählen getrennt (s. COORDINATOR_SLOTS_PER_RUNNER).
    const load = new Map<string, number>();
    const coordinatorLoad = new Map<string, number>();
    for (const row of busy) {
      if (row.runnerId !== null) {
        (row.coordinator ? coordinatorLoad : load).set(row.runnerId, row.active);
      }
    }
    const [project] = await tx.select({ maxParallelJobs: projects.maxParallelJobs }).from(projects).where(eq(projects.id, projectId)).limit(1);
    const capacity = runnerCapacity(project?.maxParallelJobs, this.config.runnerMaxConcurrentJobs);

    const assignments: Assignment[] = [];
    const notices: { job: JobRow; body: string }[] = [];
    for (const job of queued) {
      const waitingFor = blockers.filter((blocker) => blocker.jobId === job.id && blocker.status !== "succeeded");
      const firstWaiting = waitingFor[0];
      if (firstWaiting !== undefined) {
        const failedWaiting = waitingFor.find((blocker) => blocker.status === "failed" || blocker.status === "cancelled");
        const reason =
          failedWaiting === undefined ? `Wartet auf #${String(firstWaiting.number)}` : `Wartet auf #${String(failedWaiting.number)} (fehlgeschlagen)`;
        if (job.queueReason !== reason) {
          await tx.update(jobs).set({ queueReason: reason }).where(eq(jobs.id, job.id));
          notices.push({ job, body: `Job #${String(job.number)}: ${reason}.` });
        }
        continue;
      }
      const capable = available.filter((runner) => hostHasCapability(runner, job.capability));
      // Ein Runner, dessen Host für diese Capability abgemeldet ist, bekommt den Job nicht (er würde gleich wieder scheitern).
      const signedIn = capable.filter((runner) => !loginExpired(runner, job.capability));
      const allowed = signedIn.filter((runner) => policyAllows(runner, job.createdByUserId));
      const slots = job.coordinator ? coordinatorLoad : load;
      const limit = job.coordinator ? COORDINATOR_SLOTS_PER_RUNNER : capacity;
      const target = allowed.find((runner) => (slots.get(runner.id) ?? 0) < limit);
      if (target === undefined) {
        const blocked = loginBlock(job.capability, capable, signedIn, job.createdByUserId);
        const reason = blocked?.reason ?? reasonFor(job.capability, capable, allowed);
        if (job.queueReason !== reason) {
          await tx.update(jobs).set({ queueReason: reason, waitingForLogin: blocked?.waiting ?? null }).where(eq(jobs.id, job.id));
          notices.push({ job, body: `Job #${String(job.number)} wartet: ${reason}` });
        }
        continue;
      }
      const updated = await tx
        .update(jobs)
        .set({ status: "assigned", runnerId: target.id, queueReason: null, waitingForLogin: null, assignedAt: new Date() })
        .where(and(eq(jobs.id, job.id), eq(jobs.status, "queued")))
        .returning({ id: jobs.id });
      if (updated.length === 0) {
        continue;
      }
      slots.set(target.id, (slots.get(target.id) ?? 0) + 1);
      assignments.push({ jobId: job.id, hostId: target.hostId });
      notices.push({ job, body: `Job #${String(job.number)} dem Runner von ${target.ownerName} auf Host ${target.hostName} zugewiesen.` });
    }
    return { scanned: queued.length, assignments, notices };
  }
}
