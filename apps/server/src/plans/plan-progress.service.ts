import { Inject, Injectable } from "@nestjs/common";
import { type JobStatus } from "@orca/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { changeSets, jobs, planTasks, plans } from "../db/schema.js";

/** Stand einer Teilaufgabe für die Bewertung des Plans. */
export type TaskState = "succeeded" | "failed" | "cancelled" | "blocked" | "pending";

/** Eine Teilaufgabe mit dem Status ihres Jobs; `jobStatus` ist `null`, solange kein Job existiert. */
export interface TaskFact {
  readonly key: string;
  readonly dependsOn: readonly string[];
  readonly jobStatus: JobStatus | null;
}

/**
 * Der Stand aller Teilaufgaben. Eine wartende Aufgabe ist `blocked`, wenn ein Vorgänger fehlgeschlagen, abgebrochen oder
 * selbst blockiert ist (sie startet dann nie); sonst `pending`. Die Abhängigkeiten sind azyklisch (geprüft beim Vorschlag).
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
          state = "failed";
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
    private readonly chat: ChatService,
  ) {}

  /** Nach dem Ende eines Jobs (nach dem Commit): gehört er zu einem Plan, wird der Plan bewertet. */
  async jobFinished(jobId: string): Promise<void> {
    const [link] = await this.db.select({ planId: planTasks.planId }).from(planTasks).where(eq(planTasks.jobId, jobId)).limit(1);
    if (link !== undefined) {
      await this.evaluate(link.planId);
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
    const states = planTaskStates(rows.map((row) => ({ key: row.key, dependsOn: row.dependsOn, jobStatus: row.status ?? null })));
    if ([...states.values()].some((state) => state === "pending")) {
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
    if (plan.messageId !== null) {
      await this.chat.announceUpdated([{ id: plan.messageId, projectId: plan.projectId }]);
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
