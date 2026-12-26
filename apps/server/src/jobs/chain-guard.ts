import type { ChainLimitsConfig } from "@orca/protocol";
import { eq, or, sql } from "drizzle-orm";
import type { Database, Transaction } from "../db/database.module.js";
import { type JobRow, jobs } from "../db/schema.js";

// Loop protection ("Limits" plugin): every job that hello-orca or the coordinator starts on its own (plan steps,
// `request_job`, failure analyses, new attempts, conflict jobs, approval runs) belongs to the chain of the job that a human
// started. The scheduler holds further jobs of a chain once it has reached one of the project's limits; a human then
// continues (the limits apply once more) or stops the chain.

/** What a chain has used so far, up to and including the job that is about to start. */
export interface ChainUsage {
  /** Position of the job in its chain (1 = the root). */
  readonly jobs: number;
  /** Minutes that the chain's jobs have worked (start to end, or until now), without the time they waited for a human's answer. */
  readonly runtimeMinutes: number;
  readonly costUsd: number;
  /** Input and output tokens (without cache). */
  readonly tokens: number;
}

/** The root of the chain that a job started from `from` joins; `null` without `from` (the new job is a root itself). */
export async function chainRootOf(db: Database | Transaction, from: string | null): Promise<string | null> {
  if (from === null) {
    return null;
  }
  const [origin] = await db.select({ id: jobs.id, root: jobs.chainRootJobId }).from(jobs).where(eq(jobs.id, from)).limit(1);
  return origin === undefined ? null : (origin.root ?? origin.id);
}

/**
 * The limit that the chain has reached, as a sentence ending for humans ("25 jobs"), or `undefined` if it may continue.
 * Each time a human continued the chain (`extensions`), the limits apply once more.
 */
export function chainLimitReached(usage: ChainUsage, limits: ChainLimitsConfig, extensions: number): string | undefined {
  const factor = Math.max(0, extensions) + 1;
  if (limits.maxJobs !== null && usage.jobs > limits.maxJobs * factor) {
    return `${String(limits.maxJobs * factor)} jobs`;
  }
  if (limits.maxRuntimeMinutes !== null && usage.runtimeMinutes >= limits.maxRuntimeMinutes * factor) {
    return `${formatMinutes(limits.maxRuntimeMinutes * factor)} run time`;
  }
  if (limits.maxCostUsd !== null && usage.costUsd >= limits.maxCostUsd * factor) {
    return `$${(limits.maxCostUsd * factor).toFixed(2)} costs`;
  }
  if (limits.maxTokens !== null && usage.tokens >= limits.maxTokens * factor) {
    return `${(limits.maxTokens * factor).toLocaleString("en-US")} tokens`;
  }
  return undefined;
}

/** The queue reason of a held job. */
export function chainHoldReason(limit: string): string {
  return `Loop protection: the chain has reached its limit (${limit})`;
}

function formatMinutes(minutes: number): string {
  if (minutes < 60 || minutes % 60 !== 0) {
    return `${String(minutes)} min`;
  }
  const hours = minutes / 60;
  return `${String(hours)} h`;
}

/**
 * Usage of the chain of `job` (which must belong to a chain): its position among the chain's jobs by creation, the run
 * time, costs and tokens of all jobs of the chain. Time in which a job waited for a human's answer does not count: a
 * question left open overnight is no endless loop.
 */
export async function chainUsageOf(db: Database | Transaction, job: Pick<JobRow, "id" | "chainRootJobId" | "number" | "attempt">, now: Date): Promise<ChainUsage> {
  const root = job.chainRootJobId ?? job.id;
  const member = or(eq(jobs.id, root), eq(jobs.chainRootJobId, root));
  // The creation time from the database itself: JavaScript dates lose the microseconds.
  const createdAt = sql`(select j.created_at from jobs j where j.id = ${job.id})`;
  const before = sql`(${jobs.createdAt} < ${createdAt} or (${jobs.createdAt} = ${createdAt} and (${jobs.number}, ${jobs.attempt}) <= (${job.number}, ${job.attempt})))`;
  const nowSql = sql`${now.toISOString()}::timestamptz`;
  const ended = sql`coalesce(jobs.finished_at, ${nowSql})`;
  // Overlapping questions of a job count once (range_agg merges them).
  const waitedSeconds = sql`coalesce((
    select sum(extract(epoch from (upper(w) - lower(w))))
    from unnest((
      select range_agg(tstzrange(q.created_at, greatest(q.created_at, least(coalesce(q.answered_at, q.closed_at, ${nowSql}), ${ended}))))
      from agent_questions q where q.job_id = jobs.id
    )) w
  ), 0)`;
  const [row] = await db
    .select({
      position: sql<number>`count(*) filter (where ${before})`.mapWith(Number),
      runtimeSeconds: sql<number>`coalesce(sum(extract(epoch from (${ended} - ${jobs.startedAt})) - ${waitedSeconds}) filter (where ${jobs.startedAt} is not null), 0)`.mapWith(Number),
      costUsd: sql<number>`coalesce(sum(${jobs.costUsd}), 0)`.mapWith(Number),
      tokens: sql<number>`coalesce(sum(coalesce(${jobs.inputTokens}, 0) + coalesce(${jobs.outputTokens}, 0)), 0)`.mapWith(Number),
    })
    .from(jobs)
    .where(member);
  return {
    jobs: row?.position ?? 1,
    runtimeMinutes: Math.max(0, (row?.runtimeSeconds ?? 0) / 60),
    costUsd: row?.costUsd ?? 0,
    tokens: row?.tokens ?? 0,
  };
}

/** Filter for all jobs of the chain with root `rootId` (including the root). */
export function chainMembers(rootId: string) {
  return or(eq(jobs.id, rootId), eq(jobs.chainRootJobId, rootId));
}
