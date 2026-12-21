import { ACTIVE_JOB_STATUSES, PendingDecision } from "@orca/protocol";
import { type SQL, sql } from "drizzle-orm";
import { changeSets, jobs, projects } from "../db/schema.js";

/**
 * SQL expression for `Job.pendingDecision`, for a query over `jobs` that left-joins `change_sets` on the job. A finished,
 * open job's change set waits for a human when nobody else is going to decide:
 * - `approval`: the change set is open, and either auto-merge is off in the project and the approval was requested
 *   (`approval_requested_at`; after a day also without a request, so that none is forgotten), or auto-merge gave up or
 *   is blocked (`auto_merge_notice`). While hello-orca still waits for checks or the plan, nobody is asked yet.
 * - `conflict`: merge conflict, and no conflict job was started on the branch afterwards.
 * While a coordinator approval run assesses the change set, the coordinator is on it: no decision is pending yet.
 */
export function pendingDecisionColumn(): SQL<string | null> {
  const active = sql.join(
    ACTIVE_JOB_STATUSES.map((status) => sql`${status}`),
    sql`, `,
  );
  return sql<string | null>`(case
    when ${jobs.status} <> 'succeeded' or ${jobs.closedAt} is not null or ${changeSets.id} is null then null
    when exists (select 1 from ${jobs} as review where review.reviews_job_id = ${jobs.id} and review.status in (${active})) then null
    when ${changeSets.status} = 'open'
      and (${changeSets.autoMergeNotice} is not null
        or ((${changeSets.approvalRequestedAt} is not null or ${changeSets.createdAt} < now() - interval '24 hours')
          and not coalesce((select p.auto_merge from ${projects} as p where p.id = ${jobs.projectId}), false)))
      then 'approval'
    when ${changeSets.status} = 'conflict'
      and not exists (select 1 from ${jobs} as resolver where resolver.project_id = ${jobs.projectId} and resolver.branch = ${jobs.branch} and resolver.existing_branch and resolver.created_at > ${jobs.createdAt})
      then 'conflict'
    else null
  end)`;
}

/** Reads the column value; unknown values count as nothing pending. */
export function toPendingDecision(value: unknown): PendingDecision | null {
  const parsed = PendingDecision.safeParse(value);
  return parsed.success ? parsed.data : null;
}
