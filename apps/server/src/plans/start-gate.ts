import { planBranchName } from "@orca/protocol";
import { and, desc, eq, inArray } from "drizzle-orm";
import { type Database, type Transaction } from "../db/database.module.js";
import { jobRepositories, jobs, plans } from "../db/schema.js";

// `startAfter` of a plan: its tasks only start once every named earlier work is merged. A number is a job's number; a
// plan has the number of the coordinator job that proposed it. The scheduler asks before it assigns a task.

/** What `gateReason` needs of a repository result of one of the awaited work's jobs. */
export interface PublishedRepository {
  readonly alias: string;
  readonly branch: string;
  readonly commitCount: number;
  readonly pullRequestUrl: string | null;
  readonly prState: string | null;
}

/**
 * Whether commits on the branch are not in the default branch yet. Several jobs can share a pull request and only the
 * latest one's rows are refreshed, so a pull request counts as merged as soon as any row says so. Commits without a
 * pull request are open unless the same branch has one.
 */
export function hasUnmergedCommits(rows: readonly PublishedRepository[]): boolean {
  const merged = new Set(rows.flatMap((row) => (row.prState === "merged" && row.pullRequestUrl !== null ? [row.pullRequestUrl] : [])));
  const branchesWithPr = new Set(rows.flatMap((row) => (row.pullRequestUrl === null ? [] : [`${row.alias}\0${row.branch}`])));
  return rows.some((row) =>
    row.pullRequestUrl === null ? row.commitCount > 0 && !branchesWithPr.has(`${row.alias}\0${row.branch}`) : !merged.has(row.pullRequestUrl),
  );
}

/** Why the awaited work #`number` is not merged yet, as a queue reason; `undefined` once it is. */
async function gateReason(db: Database | Transaction, projectId: string, number: number): Promise<string | undefined> {
  const attempts = await db
    .select({ id: jobs.id, status: jobs.status, branch: jobs.branch, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.projectId, projectId), eq(jobs.number, number)))
    .orderBy(desc(jobs.attempt));
  const latest = attempts[0];
  // The awaited work was deleted: nothing left to wait for.
  if (latest === undefined) {
    return undefined;
  }
  const label = `#${String(number)}`;
  const [plan] = await db
    .select({ status: plans.status, closedAt: plans.closedAt })
    .from(plans)
    .where(inArray(plans.coordinatorJobId, attempts.map((row) => row.id)))
    .limit(1);
  let branch = latest.branch;
  if (plan !== undefined) {
    // Closed by the coordinator: done another way or obsolete.
    if (plan.closedAt !== null) {
      return undefined;
    }
    if (plan.status === "rejected") {
      return `Waiting for ${label} (plan rejected)`;
    }
    if (plan.status !== "done") {
      return plan.status === "failed" ? `Waiting for ${label} (failed)` : `Waiting for ${label} to be merged`;
    }
    branch = planBranchName(number);
  } else {
    if (latest.closedAt !== null) {
      return undefined;
    }
    if (latest.status !== "succeeded") {
      return latest.status === "failed" || latest.status === "cancelled" ? `Waiting for ${label} (failed)` : `Waiting for ${label} to be merged`;
    }
  }
  const rows = await db
    .select({
      alias: jobRepositories.alias,
      branch: jobRepositories.branch,
      commitCount: jobRepositories.commitCount,
      pullRequestUrl: jobRepositories.pullRequestUrl,
      prState: jobRepositories.prState,
    })
    .from(jobRepositories)
    .innerJoin(jobs, eq(jobs.id, jobRepositories.jobId))
    .where(and(eq(jobs.projectId, projectId), eq(jobs.branch, branch)));
  return hasUnmergedCommits(rows) ? `Waiting for ${label} to be merged` : undefined;
}

/** The first of the awaited works that is not merged yet, as a queue reason; `undefined` if all are. */
export async function startGateReason(db: Database | Transaction, projectId: string, startAfter: readonly number[]): Promise<string | undefined> {
  for (const number of startAfter) {
    const reason = await gateReason(db, projectId, number);
    if (reason !== undefined) {
      return reason;
    }
  }
  return undefined;
}
