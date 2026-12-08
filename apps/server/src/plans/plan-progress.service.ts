import { Inject, Injectable } from "@nestjs/common";
import { type JobStatus } from "@orca/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { changeSets, jobs, type PlanRow, planTasks, plans, projects } from "../db/schema.js";
import { loadChangeSetContext, runnerReady } from "../change-sets/change-set-loader.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";

/** Stand einer Teilaufgabe für die Bewertung des Plans. */
export type TaskState = "succeeded" | "failed" | "cancelled" | "blocked" | "pending";

/** Eine Teilaufgabe mit dem Status ihres Jobs; `jobStatus` ist `null`, solange kein Job existiert. */
export interface TaskFact {
  readonly key: string;
  readonly dependsOn: readonly string[];
  readonly jobStatus: JobStatus | null;
  /** Der Job ist fehlgeschlagen, aber der Koordinator kümmert sich gerade darum (Fehleranalyse läuft). */
  readonly recovering?: boolean | undefined;
}

/**
 * Der Stand aller Teilaufgaben. Eine wartende Aufgabe ist `blocked`, wenn ein Vorgänger fehlgeschlagen, abgebrochen oder
 * selbst blockiert ist (sie startet dann nie); sonst `pending`. Ein fehlgeschlagener Job, um den sich der Koordinator gerade
 * kümmert, zählt als `pending`: Der Plan bleibt offen, bis die Fehleranalyse entschieden hat. Die Abhängigkeiten sind azyklisch (geprüft beim Vorschlag).
 */
export function planTaskStates(tasks: readonly TaskFact[]): Map<string, TaskState> {
  const byKey = new Map(tasks.map((task) => [task.key, task]));
  const memo = new Map<string, TaskState>();
  const stateOf = (key: string): TaskState => {
    const known = memo.get(key);
    if (known !== undefined) {
      return known;
    }
    const task = byKey.get(key);
    let state: TaskState = "pending";
    if (task !== undefined) {
      switch (task.jobStatus) {
        case "succeeded":
          state = "succeeded";
          break;
        case "failed":
          state = task.recovering === true ? "pending" : "failed";
          break;
        case "cancelled":
          state = "cancelled";
          break;
        case "queued":
          state = task.dependsOn.some((dependency) => {
            const depState = stateOf(dependency);
            return depState === "failed" || depState === "cancelled" || depState === "blocked";
          })
            ? "blocked"
            : "pending";
          break;
        default:
          state = "pending";
      }
    }
    memo.set(key, state);
    return state;
  };
  for (const task of tasks) {
    stateOf(task.key);
  }
  return memo;
}

/** Eine Teilaufgabe mit Ziel und Job für den Fortschrittstext. */
export interface ProgressTask {
  readonly key: string;
  readonly target: string;
  readonly number: number | null;
  readonly jobStatus: JobStatus | null;
  readonly recovering?: boolean | undefined;
}

const RUNNING_JOB_STATUSES: readonly JobStatus[] = ["assigned", "running", "waiting_for_input"];
const OPEN_JOB_STATUSES: JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];

/**
 * Kurzer Zwischenstand eines laufenden Plans: erledigte Teilaufgaben, laufende (Job Assigned/Running/Waiting) und
 * wartende (Job in der Queue oder noch ohne Job). Reine Funktion, damit sie ohne Datenbank testbar ist.
 */
export function planProgressText(tasks: readonly ProgressTask[], states: ReadonlyMap<string, TaskState>): string {
  const done = tasks.filter((task) => states.get(task.key) === "succeeded").length;
  const running = tasks.filter((task) => task.jobStatus !== null && RUNNING_JOB_STATUSES.includes(task.jobStatus));
  const recovering = tasks.filter((task) => task.recovering === true && task.jobStatus === "failed");
  const waiting = tasks.filter((task) => states.get(task.key) === "pending" && !running.includes(task) && !recovering.includes(task));
  const parts = [`Fortschritt: ${String(done)} von ${String(tasks.length)} Teilaufgaben fertig.`];
  if (running.length > 0) {
    const list = running.map((task) => `${task.key} (@${task.target}${task.number === null ? "" : `, Job #${String(task.number)}`})`);
    parts.push(`Läuft gerade: ${list.join(", ")}.`);
  }
  if (recovering.length > 0) {
    const list = recovering.map((task) => `${task.key}${task.number === null ? "" : ` (Job #${String(task.number)})`}`);
    parts.push(`Fehlgeschlagen, der Koordinator kümmert sich: ${list.join(", ")}.`);
  }
  if (waiting.length > 0) {
    parts.push(`Wartet: ${waiting.map((task) => task.key).join(", ")}.`);
  }
  return parts.join(" ");
}

/**
 * Fortschritt eines Plans (FR-KOOR-05): Endet ein Job eines Plans, wird geprüft, ob alle Teilaufgaben abgeschlossen oder
 * blockiert sind. Dann wird der Plan `done` (alles erfolgreich) bzw. `failed` und die Zusammenfassung steht im Thread des
 * Koordinators; Change Sets, die auf Review warten, sind dort genannt.
 *
 * Kein Abhängigkeit zum Jobs-Dienst, damit `JobsService` diesen Dienst für Abschlüsse nutzen kann.
 */
@Injectable()
export class PlanProgressService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
  ) {}

  /** Nach dem Ende eines Jobs (nach dem Commit): gehört er zu einem Plan, wird der Plan bewertet. */
  async jobFinished(jobId: string): Promise<void> {
    const [link] = await this.db.select({ planId: planTasks.planId }).from(planTasks).where(eq(planTasks.jobId, jobId)).limit(1);
    if (link !== undefined) {
      await this.evaluate(link.planId);
      return;
    }
    // Eine Fehleranalyse ist zu Ende: Der Plan des fehlgeschlagenen Jobs (oder seines neuen Versuchs) wird neu bewertet.
    const [job] = await this.db.select({ recoversJobId: jobs.recoversJobId }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    const recovered = job?.recoversJobId ?? null;
    if (recovered === null) {
      return;
    }
    const retries = await this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.retryOfJobId, recovered));
    const candidates = [recovered, ...retries.map((row) => row.id)];
    const [plan] = await this.db.select({ planId: planTasks.planId }).from(planTasks).where(inArray(planTasks.jobId, candidates)).limit(1);
    if (plan !== undefined) {
      await this.evaluate(plan.planId);
    }
  }

  /** Bewertet einen laufenden Plan; ist er abgeschlossen, wird er gesetzt und gemeldet. Mehrfacher Aufruf ist harmlos. */
  async evaluate(planId: string): Promise<void> {
    const [plan] = await this.db.select().from(plans).where(and(eq(plans.id, planId), eq(plans.status, "executing"))).limit(1);
    if (plan === undefined) {
      return;
    }
    const rows = await this.db
      .select({ key: planTasks.key, dependsOn: planTasks.dependsOn, target: planTasks.target, jobId: planTasks.jobId, status: jobs.status, number: jobs.number })
      .from(planTasks)
      .leftJoin(jobs, eq(jobs.id, planTasks.jobId))
      .where(eq(planTasks.planId, planId))
      .orderBy(asc(planTasks.position));
    const failedJobIds = rows.flatMap((row) => (row.status === "failed" && row.jobId !== null ? [row.jobId] : []));
    const recovering = new Set(
      failedJobIds.length === 0
        ? []
        : (
            await this.db
              .select({ recoversJobId: jobs.recoversJobId })
              .from(jobs)
              .where(and(inArray(jobs.recoversJobId, failedJobIds), inArray(jobs.status, OPEN_JOB_STATUSES)))
          ).flatMap((row) => (row.recoversJobId === null ? [] : [row.recoversJobId])),
    );
    const isRecovering = (jobId: string | null): boolean => jobId !== null && recovering.has(jobId);
    const states = planTaskStates(rows.map((row) => ({ key: row.key, dependsOn: row.dependsOn, jobStatus: row.status ?? null, recovering: isRecovering(row.jobId) })));
    if ([...states.values()].some((state) => state === "pending")) {
      const coordinator = await this.coordinatorThread(plan.coordinatorJobId);
      if (coordinator !== undefined) {
        const body = planProgressText(
          rows.map((row) => ({ key: row.key, target: row.target, number: row.number, jobStatus: row.status ?? null, recovering: isRecovering(row.jobId) })),
          states,
        );
        await this.chat.post({ projectId: plan.projectId, threadId: coordinator.threadRootMessageId, kind: "system", body });
      }
      return;
    }
    const succeeded = [...states.values()].every((state) => state === "succeeded");
    const next = succeeded ? "done" : "failed";
    const [claimed] = await this.db
      .update(plans)
      .set({ status: next })
      .where(and(eq(plans.id, planId), eq(plans.status, "executing")))
      .returning({ id: plans.id });
    if (claimed === undefined) {
      return;
    }

    const jobIds = rows.flatMap((row) => (row.jobId === null ? [] : [row.jobId]));
    const sets = jobIds.length === 0 ? [] : await this.db.select({ jobId: changeSets.jobId, status: changeSets.status }).from(changeSets).where(inArray(changeSets.jobId, jobIds));
    const lines = [succeeded ? "Plan abgeschlossen: alle Teilaufgaben sind erfolgreich." : "Plan abgeschlossen: nicht alle Teilaufgaben sind erfolgreich."];
    for (const row of rows) {
      const state = states.get(row.key) ?? "pending";
      const set = sets.find((candidate) => candidate.jobId === row.jobId);
      const review = set?.status === "open" ? " · Change Set bereit zum Review" : set === undefined ? "" : ` · Change Set: ${set.status}`;
      lines.push(`- ${row.key} (@${row.target}): ${stateText(state, row.number)}${review}`);
    }
    const coordinator = await this.coordinatorThread(plan.coordinatorJobId);
    if (coordinator !== undefined) {
      await this.chat.post({ projectId: plan.projectId, threadId: coordinator.threadRootMessageId, kind: "system", body: lines.join("\n") });
    }
    await this.chat.announceUpdated(planMessageIds(plan).map((id) => ({ id, projectId: plan.projectId })));
    await this.refreshChangeSets(plan.projectId, jobIds);
  }

  /**
   * Der Plan ist `done` oder `failed`: Für offene Change Sets seiner Jobs wird der PR-Stand neu abgefragt, wenn das
   * Projekt Auto-Merge hat. Die Antwort des Hosts (`prStatus`) löst dann den Merge oder die Meldung aus. Nutzt den Bus
   * statt `JobsService`/`ChangeSetsService`, um keine Abhängigkeit im Kreis zu erzeugen.
   */
  private async refreshChangeSets(projectId: string, jobIds: readonly string[]): Promise<void> {
    const [project] = await this.db.select({ autoMerge: projects.autoMerge }).from(projects).where(eq(projects.id, projectId)).limit(1);
    if (project?.autoMerge !== true) {
      return;
    }
    for (const jobId of jobIds) {
      const context = await loadChangeSetContext(this.db, jobId);
      if (context?.changeSet?.status === "open" && runnerReady(context.runner)) {
        await this.pubsub.publish({ type: "hostRefreshChangeSet", hostId: context.runner.hostId, jobId, changeSetId: context.changeSet.id });
      }
    }
  }

  private async coordinatorThread(coordinatorJobId: string): Promise<{ threadRootMessageId: string } | undefined> {
    const [row] = await this.db.select({ threadRootMessageId: jobs.threadRootMessageId }).from(jobs).where(eq(jobs.id, coordinatorJobId)).limit(1);
    return row;
  }
}

function stateText(state: TaskState, number: number | null): string {
  const label = number === null ? "" : `Job #${String(number)} `;
  switch (state) {
    case "succeeded":
      return `${label}erfolgreich`;
    case "failed":
      return `${label}fehlgeschlagen`;
    case "cancelled":
      return `${label}abgebrochen`;
    case "blocked":
      return "nicht gestartet (ein Vorgänger ist fehlgeschlagen)";
    case "pending":
      return `${label}offen`;
  }
}

/** Die Nachrichten, die die Plan-Karte zeigen (Thread des Koordinators, Hinweis im Hauptkanal). */
export function planMessageIds(plan: Pick<PlanRow, "messageId" | "pointerMessageId">): string[] {
  return [plan.messageId, plan.pointerMessageId].filter((id): id is string => id !== null);
}
