import type { ChangeSetStatus, ChecksState, JobStatus, PlanStatus, PullRequestState } from "@orca/protocol";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { HandleExecutor } from "../common/project-handles.js";
import { changeSets, jobRepositories, jobs, plans, planTasks } from "../db/schema.js";

// Projektstand für den Koordinator: Jobs, Pläne, Pull Requests und Change Sets aus den Daten von hello-orca. Der Koordinator
// soll Fragen wie «Sind alle Jobs durch?» damit beantworten statt im Code zu raten. Der Stand wird erst bei der Zuweisung
// an den Runner gebaut (nicht beim Anlegen), damit er auch nach einer Wartezeit in der Queue aktuell ist.

/** Zeitraum, aus dem abgeschlossene Jobs und Pläne im Projektstand auftauchen. */
export const PROJECT_STATUS_WINDOW_MS = 48 * 60 * 60 * 1000;
/** Höchstens so viele Jobs bzw. Pläne zeigt der Projektstand einzeln; die Zählung umfasst immer alle Jobs. */
export const PROJECT_STATUS_MAX_JOBS = 40;
export const PROJECT_STATUS_MAX_PLANS = 10;
/** Länge, auf die Aufträge, Fehler und Tätigkeiten gekürzt werden. */
const MAX_SNIPPET = 140;

/** Change Sets, an denen noch etwas zu tun ist; solche Jobs zeigt der Stand unabhängig vom Alter. */
const UNRESOLVED_CHANGE_SETS: readonly ChangeSetStatus[] = ["open", "approved", "merging", "partially_merged", "conflict", "failed"];
const ACTIVE_STATUSES: readonly JobStatus[] = ["queued", "assigned", "running", "waiting_for_input"];

/** Ein Pull Request eines Jobs in einem Repository. */
export interface StatusPullRequest {
  readonly alias: string;
  readonly number: number | null;
  readonly url: string | null;
  readonly state: PullRequestState | null;
  readonly checks: ChecksState | null;
  readonly pushed: boolean;
  readonly commitCount: number;
}

/** Ein Job, wie der Koordinator ihn sehen muss. */
export interface StatusJob {
  readonly number: number;
  readonly agentHandle: string;
  readonly coordinator: boolean;
  readonly status: JobStatus;
  readonly instruction: string;
  readonly queueReason: string | null;
  readonly activity: string | null;
  readonly error: string | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
  /** Nummer des neuen Versuchs, wenn dieser Job erneut gestartet wurde; dann ist er erledigt. */
  readonly retriedBy: number | null;
  /** Vom Koordinator geschlossen (erledigt, ersetzt, überholt) mit Begründung; `null`, wenn offen. */
  readonly closed: { readonly reason: string | null } | null;
  readonly changeSet: { readonly status: ChangeSetStatus; readonly error: string | null } | null;
  readonly pullRequests: readonly StatusPullRequest[];
}

/** Eine Teilaufgabe eines Plans mit dem Stand ihres Jobs (`null`, solange der Plan nicht läuft). */
export interface StatusPlanTask {
  readonly key: string;
  readonly target: string;
  readonly job: { readonly number: number; readonly status: JobStatus } | null;
}

export interface StatusPlan {
  readonly summary: string;
  readonly status: PlanStatus;
  readonly coordinatorJobNumber: number;
  readonly createdAt: Date;
  /** Vom Koordinator geschlossen (`close_plan`) mit Begründung; `null`, wenn nicht. */
  readonly closed: { readonly reason: string | null } | null;
  readonly tasks: readonly StatusPlanTask[];
}

/** Der Projektstand zu einem Zeitpunkt. */
export interface ProjectStatus {
  readonly now: Date;
  /** Anzahl aller Jobs des Projekts je Status (ohne Koordinator-Läufe). */
  readonly totals: Readonly<Partial<Record<JobStatus, number>>>;
  readonly jobs: readonly StatusJob[];
  /** Jobs, die über die Obergrenze hinaus weggelassen wurden. */
  readonly omittedJobs: number;
  readonly plans: readonly StatusPlan[];
}

/**
 * Lädt den Projektstand: aktive Jobs, Jobs mit offenem Change Set und die Jobs der letzten 48 Stunden, dazu Pläne,
 * die offen sind oder kürzlich endeten. `excludeJobId` ist der fragende Koordinator-Lauf selbst.
 */
export async function loadProjectStatus(db: HandleExecutor, projectId: string, options: { readonly excludeJobId?: string; readonly now?: Date } = {}): Promise<ProjectStatus> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - PROJECT_STATUS_WINDOW_MS);
  const notSelf = options.excludeJobId === undefined ? undefined : ne(jobs.id, options.excludeJobId);

  const totalRows = await db
    .select({ status: jobs.status, value: count() })
    .from(jobs)
    .where(and(eq(jobs.projectId, projectId), eq(jobs.coordinator, false), notSelf))
    .groupBy(jobs.status);
  const totals: Partial<Record<JobStatus, number>> = {};
  for (const row of totalRows) {
    totals[row.status] = row.value;
  }

  const relevant = or(
    inArray(jobs.status, ACTIVE_STATUSES),
    gte(jobs.createdAt, since),
    and(isNotNull(jobs.finishedAt), gte(jobs.finishedAt, since)),
    and(inArray(changeSets.status, UNRESOLVED_CHANGE_SETS), isNull(jobs.closedAt)),
  );
  const jobRows = await db
    .select({ job: jobs, changeSetStatus: changeSets.status, changeSetError: changeSets.error })
    .from(jobs)
    .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
    .where(and(eq(jobs.projectId, projectId), notSelf, relevant))
    .orderBy(desc(jobs.number))
    .limit(PROJECT_STATUS_MAX_JOBS + 1);
  const shown = jobRows.slice(0, PROJECT_STATUS_MAX_JOBS);
  const [relevantCount] =
    jobRows.length > PROJECT_STATUS_MAX_JOBS
      ? await db
          .select({ value: count() })
          .from(jobs)
          .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
          .where(and(eq(jobs.projectId, projectId), notSelf, relevant))
      : [{ value: shown.length }];

  const jobIds = shown.map((row) => row.job.id);
  const repoRows =
    jobIds.length === 0 ? [] : await db.select().from(jobRepositories).where(inArray(jobRepositories.jobId, jobIds)).orderBy(asc(jobRepositories.alias));

  const retries =
    jobIds.length === 0
      ? []
      : await db.select({ retryOf: jobs.retryOfJobId, number: jobs.number }).from(jobs).where(inArray(jobs.retryOfJobId, jobIds)).orderBy(asc(jobs.number));
  const statusJobs: StatusJob[] = shown.map(({ job, changeSetStatus, changeSetError }) => ({
    number: job.number,
    agentHandle: job.agentHandle,
    coordinator: job.coordinator,
    status: job.status,
    instruction: job.instruction,
    queueReason: job.queueReason,
    activity: job.activity,
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    retriedBy: retries.filter((retry) => retry.retryOf === job.id).at(-1)?.number ?? null,
    closed: job.closedAt === null ? null : { reason: job.closeReason },
    changeSet: changeSetStatus === null ? null : { status: changeSetStatus, error: changeSetError },
    pullRequests: repoRows
      .filter((repo) => repo.jobId === job.id)
      .map((repo) => ({
        alias: repo.alias,
        number: repo.prNumber,
        url: repo.pullRequestUrl,
        state: repo.prState,
        checks: repo.checks,
        pushed: repo.pushed,
        commitCount: repo.commitCount,
      })),
  }));

  const planRows = await db
    .select({ plan: plans, coordinatorJobNumber: jobs.number })
    .from(plans)
    .innerJoin(jobs, eq(jobs.id, plans.coordinatorJobId))
    .where(and(eq(plans.projectId, projectId), or(inArray(plans.status, ["proposed", "approved", "executing"]), gte(plans.createdAt, since))))
    .orderBy(desc(plans.createdAt))
    .limit(PROJECT_STATUS_MAX_PLANS);
  const planIds = planRows.map((row) => row.plan.id);
  const taskRows =
    planIds.length === 0
      ? []
      : await db
          .select({ planId: planTasks.planId, key: planTasks.key, target: planTasks.target, jobNumber: jobs.number, jobStatus: jobs.status })
          .from(planTasks)
          .leftJoin(jobs, eq(jobs.id, planTasks.jobId))
          .where(inArray(planTasks.planId, planIds))
          .orderBy(asc(planTasks.position), asc(planTasks.key));
  const statusPlans: StatusPlan[] = planRows.map(({ plan, coordinatorJobNumber }) => ({
    summary: plan.summary,
    status: plan.status,
    coordinatorJobNumber,
    createdAt: plan.createdAt,
    closed: plan.closedAt === null ? null : { reason: plan.closeReason },
    tasks: taskRows
      .filter((task) => task.planId === plan.id)
      .map((task) => ({
        key: task.key,
        target: task.target,
        job: task.jobNumber === null || task.jobStatus === null ? null : { number: task.jobNumber, status: task.jobStatus },
      })),
  }));

  return {
    now,
    totals,
    jobs: statusJobs,
    omittedJobs: Math.max(0, (relevantCount?.value ?? shown.length) - shown.length),
    plans: statusPlans,
  };
}

const JOB_STATUS_LABEL: Readonly<Record<JobStatus, string>> = {
  queued: "wartet",
  assigned: "dem Runner zugewiesen",
  running: "läuft",
  waiting_for_input: "wartet auf eine Antwort",
  succeeded: "erfolgreich",
  failed: "fehlgeschlagen",
  cancelled: "abgebrochen",
};

const CHANGE_SET_LABEL: Readonly<Record<ChangeSetStatus, string>> = {
  open: "wartet auf Freigabe",
  approved: "freigegeben, Merge steht aus",
  merging: "wird gemergt",
  merged: "gemergt",
  partially_merged: "nur teilweise gemergt",
  conflict: "Merge-Konflikt",
  failed: "Merge fehlgeschlagen",
  closed: "geschlossen",
};

const PR_STATE_LABEL: Readonly<Record<PullRequestState, string>> = {
  open: "offen",
  merged: "gemergt",
  closed: "geschlossen",
  conflict: "Konflikt",
  unknown: "Zustand unbekannt",
};

const CHECKS_LABEL: Readonly<Record<ChecksState, string>> = {
  pending: "Checks laufen",
  passing: "Checks grün",
  failing: "Checks rot",
  none: "keine Checks",
};

const PLAN_STATUS_LABEL: Readonly<Record<PlanStatus, string>> = {
  proposed: "wartet auf Freigabe",
  approved: "freigegeben",
  rejected: "abgelehnt",
  executing: "läuft",
  done: "fertig",
  failed: "fehlgeschlagen",
};

/**
 * Der Status, den die Oberfläche zeigt: Ein erfolgreicher Job, dessen Change Set im Konflikt steckt oder nicht gemergt
 * werden konnte, ist nicht «erfolgreich» im Sinne von erledigt.
 */
export function effectiveJobLabel(job: Pick<StatusJob, "status" | "changeSet" | "retriedBy" | "closed">): string {
  if (job.closed !== null) {
    const reason = job.closed.reason === null ? "" : `: ${snippet(job.closed.reason, MAX_SNIPPET)}`;
    return `geschlossen (war ${JOB_STATUS_LABEL[job.status]})${reason}`;
  }
  if (job.retriedBy !== null && (job.status === "failed" || job.status === "cancelled")) {
    return `${JOB_STATUS_LABEL[job.status]}, erneut versucht als #${String(job.retriedBy)}`;
  }
  if (job.status === "succeeded" && job.changeSet !== null) {
    if (job.changeSet.status === "conflict") {
      return "Konflikt (Code fertig, Merge-Konflikt)";
    }
    if (job.changeSet.status === "failed" || job.changeSet.status === "partially_merged") {
      return `erfolgreich, aber ${CHANGE_SET_LABEL[job.changeSet.status]}`;
    }
  }
  return JOB_STATUS_LABEL[job.status];
}

/** Ob ein Job noch Aufmerksamkeit braucht (läuft, wartet, fehlgeschlagen oder Change Set offen/im Konflikt). */
function needsAttention(job: StatusJob): boolean {
  if (job.closed !== null) {
    return false;
  }
  if (ACTIVE_STATUSES.includes(job.status) || (job.status === "failed" && job.retriedBy === null)) {
    return true;
  }
  return job.changeSet !== null && UNRESOLVED_CHANGE_SETS.includes(job.changeSet.status);
}

/** Text für den Prompt des Koordinators. */
export function projectStatusText(status: ProjectStatus): string {
  const lines: string[] = [
    "## Aktueller Projektstand (aus hello-orca, nicht aus dem Code)",
    `Stand: gerade eben, beim Start dieses Laufs. Zeiten sind relativ dazu.`,
    "",
    `Alle Jobs des Projekts (ohne Koordinator-Läufe): ${totalsText(status.totals)}.`,
  ];

  const workJobs = status.jobs.filter((job) => !job.coordinator);
  const active = workJobs.filter((job) => ACTIVE_STATUSES.includes(job.status));
  const openWork = workJobs.filter((job) => job.closed === null);
  const failed = openWork.filter((job) => job.status === "failed" && job.retriedBy === null);
  const conflicts = openWork.filter((job) => job.changeSet?.status === "conflict");
  const awaitingApproval = openWork.filter((job) => job.changeSet?.status === "open");
  lines.push(
    `Davon in der Liste unten: ${String(active.length)} aktiv, ${String(failed.length)} fehlgeschlagen ohne neuen Versuch, ${String(conflicts.length)} mit Merge-Konflikt, ${String(awaitingApproval.length)} Change Sets warten auf Freigabe.`,
  );

  lines.push("", "### Jobs (aktive, offene Change Sets und die letzten 48 Stunden; neueste zuerst)");
  if (status.jobs.length === 0) {
    lines.push("- keine");
  }
  for (const job of status.jobs) {
    lines.push(jobLine(job, status.now));
  }
  if (status.omittedJobs > 0) {
    lines.push(`- … und ${String(status.omittedJobs)} ältere Jobs, die hier aus Platzgründen fehlen.`);
  }

  lines.push("", "### Pläne (offene und die letzten 48 Stunden)");
  if (status.plans.length === 0) {
    lines.push("- keine");
  }
  for (const plan of status.plans) {
    lines.push(planLine(plan, status.now));
  }

  const open = workJobs.filter(needsAttention);
  lines.push(
    "",
    open.length === 0 && status.plans.every((plan) => plan.status !== "proposed" && plan.status !== "executing" && plan.status !== "approved")
      ? "Fazit der Daten: Kein Job läuft oder wartet, nichts ist fehlgeschlagen oder im Konflikt, kein Plan ist offen."
      : `Fazit der Daten: Offen sind noch ${open.map((job) => `#${String(job.number)}`).join(", ") || "keine Jobs"}${openPlansText(status.plans)}.`,
  );
  return lines.join("\n");
}

function totalsText(totals: ProjectStatus["totals"]): string {
  const order: readonly JobStatus[] = ["running", "waiting_for_input", "assigned", "queued", "succeeded", "failed", "cancelled"];
  const parts = order.filter((key) => (totals[key] ?? 0) > 0).map((key) => `${String(totals[key] ?? 0)} ${JOB_STATUS_LABEL[key]}`);
  return parts.length === 0 ? "noch keine" : parts.join(", ");
}

function openPlansText(list: readonly StatusPlan[]): string {
  const open = list.filter((plan) => plan.status === "proposed" || plan.status === "approved" || plan.status === "executing");
  return open.length === 0 ? "" : `; offene Pläne: ${open.map((plan) => `«${snippet(plan.summary, 60)}» (${PLAN_STATUS_LABEL[plan.status]})`).join(", ")}`;
}

function jobLine(job: StatusJob, now: Date): string {
  const parts: string[] = [`- #${String(job.number)} @${job.agentHandle}${job.coordinator ? " (Koordinator)" : ""}: ${effectiveJobLabel(job)}`];
  if (job.status === "queued" && job.queueReason !== null) {
    parts.push(`(${job.queueReason})`);
  }
  if ((job.status === "running" || job.status === "assigned") && job.activity !== null) {
    parts.push(`– gerade: ${snippet(job.activity, MAX_SNIPPET)}`);
  }
  parts.push(job.finishedAt === null ? `– angelegt ${ago(job.createdAt, now)}` : `– beendet ${ago(job.finishedAt, now)}`);
  parts.push(`– Auftrag: «${snippet(job.instruction, MAX_SNIPPET)}»`);
  if (job.status === "failed" && job.error !== null) {
    parts.push(`– Fehler: ${snippet(job.error, MAX_SNIPPET)}`);
  }
  const prs = job.pullRequests.map(pullRequestText).filter((text) => text !== "");
  if (prs.length > 0) {
    parts.push(`– ${prs.join("; ")}`);
  }
  if (job.changeSet !== null) {
    const error = job.changeSet.error === null ? "" : ` (${snippet(job.changeSet.error, MAX_SNIPPET)})`;
    parts.push(`– Change Set: ${CHANGE_SET_LABEL[job.changeSet.status]}${error}`);
  }
  return parts.join(" ");
}

function pullRequestText(pr: StatusPullRequest): string {
  if (pr.url === null) {
    return pr.pushed && pr.commitCount > 0 ? `${pr.alias}: Branch gepusht, kein PR` : "";
  }
  const name = pr.number === null ? `PR in ${pr.alias}` : `PR ${pr.alias}#${String(pr.number)}`;
  const details = [pr.state === null ? undefined : PR_STATE_LABEL[pr.state], pr.checks === null ? undefined : CHECKS_LABEL[pr.checks]].filter(
    (part): part is string => part !== undefined,
  );
  return `${name}${details.length === 0 ? "" : ` (${details.join(", ")})`} ${pr.url}`;
}

function planLine(plan: StatusPlan, now: Date): string {
  const withJobs = plan.tasks.filter((task) => task.job !== null);
  const done = withJobs.filter((task) => task.job?.status === "succeeded").length;
  const progress = withJobs.length === 0 ? `${String(plan.tasks.length)} Teilaufgaben` : `${String(done)} von ${String(plan.tasks.length)} Teilaufgaben erledigt`;
  const tasks = plan.tasks
    .map((task) => (task.job === null ? `${task.key} → @${task.target}` : `${task.key} #${String(task.job.number)} ${JOB_STATUS_LABEL[task.job.status]}`))
    .join(", ");
  const status = plan.closed === null ? PLAN_STATUS_LABEL[plan.status] : `geschlossen${plan.closed.reason === null ? "" : ` (${snippet(plan.closed.reason, MAX_SNIPPET)})`}`;
  return `- Plan «${snippet(plan.summary, MAX_SNIPPET)}» (Koordinator-Job #${String(plan.coordinatorJobNumber)}, ${ago(plan.createdAt, now)}): ${status}, ${progress}${tasks === "" ? "" : ` (${tasks})`}`;
}

/** «vor 5 Min.», «vor 3 Std.», «vor 2 Tagen». */
export function ago(then: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - then.getTime()) / 60_000));
  if (minutes < 1) {
    return "gerade eben";
  }
  if (minutes < 60) {
    return `vor ${String(minutes)} Min.`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `vor ${String(hours)} Std.`;
  }
  return `vor ${String(Math.round(hours / 24))} Tagen`;
}

function snippet(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
