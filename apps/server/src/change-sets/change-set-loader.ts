import type { ChangeSet, HostStatus, PlanStatus, RunnerState } from "@orca/protocol";
import { asc, eq } from "drizzle-orm";
import { toIso } from "../common/time.js";
import type { Database, Transaction } from "../db/database.module.js";
import { type ChangeSetRow, changeSets, hosts, type JobRepositoryRow, type JobRow, jobRepositories, jobs, planTasks, plans, projects, runners, users, type Project } from "../db/schema.js";
import { mayApproveChangeSet, mayManageJob } from "../jobs/job-permissions.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { changeSetMembers, mergeableByOrca } from "./change-set-rules.js";

/** Der Runner eines Jobs mit Host und Besitzer; `undefined`, wenn der Job keinen Runner (mehr) hat. */
export interface RunnerContext {
  readonly runnerId: string;
  readonly hostId: string;
  readonly state: RunnerState;
  readonly hostStatus: HostStatus;
  readonly hostRevoked: boolean;
  readonly ownerId: string;
  readonly ownerName: string | null;
}

/** Alles, was Change-Set-Aktionen über einen Job wissen müssen. */
export interface ChangeSetContext {
  readonly workspaceId: string;
  readonly project: Project;
  readonly job: JobRow;
  readonly changeSet: ChangeSetRow | undefined;
  /** Alle Repositories des Jobs, nach Alias sortiert (auch die ohne Änderungen). */
  readonly repositories: JobRepositoryRow[];
  readonly runner: RunnerContext | undefined;
  readonly approverName: string | null;
}

/** Lädt den Job mit Change Set, Repositories, Runner und Namen; `undefined`, wenn es den Job nicht gibt. */
export async function loadChangeSetContext(db: Database | Transaction, jobId: string): Promise<ChangeSetContext | undefined> {
  const [row] = await db
    .select({ job: jobs, project: projects, changeSet: changeSets })
    .from(jobs)
    .innerJoin(projects, eq(projects.id, jobs.projectId))
    .leftJoin(changeSets, eq(changeSets.jobId, jobs.id))
    .where(eq(jobs.id, jobId))
    .limit(1);
  if (row === undefined) {
    return undefined;
  }
  const repositories = await db.select().from(jobRepositories).where(eq(jobRepositories.jobId, jobId)).orderBy(asc(jobRepositories.alias));
  const runner = row.job.runnerId === null ? undefined : await runnerContextOf(db, row.job.runnerId);
  const approverName = row.changeSet?.approvedBy ? await nameOf(db, row.changeSet.approvedBy) : null;
  return {
    workspaceId: row.project.workspaceId,
    project: row.project,
    job: row.job,
    changeSet: row.changeSet ?? undefined,
    repositories,
    runner,
    approverName,
  };
}

/** Das Change Set in der Form der API, aus Sicht des anfragenden Benutzers; `null`, wenn der Job keines hat. */
export function changeSetViewOf(context: ChangeSetContext, membership: WorkspaceMembership): ChangeSet | null {
  const changeSet = context.changeSet;
  if (changeSet === undefined) {
    return null;
  }
  return {
    id: changeSet.id,
    jobId: changeSet.jobId,
    status: changeSet.status,
    mergeMethod: context.project.mergeMethod,
    approvedById: changeSet.approvedBy,
    approvedByName: context.approverName,
    approvedAt: changeSet.approvedAt === null ? null : toIso(changeSet.approvedAt),
    mergedAt: changeSet.mergedAt === null ? null : toIso(changeSet.mergedAt),
    error: changeSet.error,
    mergeableByOrca: mergeableByOrca(changeSetMembers(context.repositories)),
    canApprove: mayApproveChangeSet(membership, context.project.membersMayMerge, context.job.createdByUserId),
    canResolveConflicts: mayManageJob(membership, context.job.createdByUserId, context.runner?.ownerId ?? null),
  };
}

/** Der Runner ist bereit, Merge- und Abfrage-Befehle anzunehmen: läuft, und der Host ist verbunden (nicht offline oder entfernt). */
export function runnerReady(runner: RunnerContext | undefined): runner is RunnerContext {
  return runner?.state === "running" && runner.hostStatus !== "offline" && !runner.hostRevoked;
}

/** Die Meldung, wenn der Runner für Merge oder Abfrage nicht erreichbar ist (FR-MERGE-03). */
export function runnerOfflineText(runner: RunnerContext | undefined): string {
  return `Runner von ${runner?.ownerName ?? "dem Runner-Besitzer"} ist offline.`;
}

async function runnerContextOf(db: Database | Transaction, runnerId: string): Promise<RunnerContext | undefined> {
  const [row] = await db
    .select({ runner: runners, host: hosts, owner: users })
    .from(runners)
    .innerJoin(hosts, eq(hosts.id, runners.hostId))
    .innerJoin(users, eq(users.id, runners.ownerUserId))
    .where(eq(runners.id, runnerId))
    .limit(1);
  if (row === undefined) {
    return undefined;
  }
  return {
    runnerId: row.runner.id,
    hostId: row.host.id,
    state: row.runner.state,
    hostStatus: row.host.status,
    hostRevoked: row.host.revokedAt !== null,
    ownerId: row.owner.id,
    ownerName: row.owner.displayName,
  };
}

async function nameOf(db: Database | Transaction, userId: string): Promise<string | null> {
  const [row] = await db.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.displayName ?? null;
}

/** Stand des Plans, zu dem der Job als Teilaufgabe gehört; `null`, wenn der Job zu keinem Plan gehört. */
export async function planStatusOfJob(db: Database | Transaction, jobId: string): Promise<PlanStatus | null> {
  const [row] = await db
    .select({ status: plans.status })
    .from(planTasks)
    .innerJoin(plans, eq(plans.id, planTasks.planId))
    .where(eq(planTasks.jobId, jobId))
    .limit(1);
  return row?.status ?? null;
}
