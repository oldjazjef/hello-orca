import { MANAGER_ROLES, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/**
 * May the user cancel the job, restart it or trigger a conflict job (FR-JOB-08, FR-JOB-10): creator,
 * owner of the runner as well as owners and admins. Agents are never included here; they do not act via HTTP.
 */
export function mayManageJob(membership: WorkspaceMembership, createdByUserId: string | null, runnerOwnerId: string | null): boolean {
  return MANAGER_ROLES.includes(membership.role) || createdByUserId === membership.userId || runnerOwnerId === membership.userId;
}

/**
 * May the user approve and merge a change set (FR-MERGE-03): owners and admins always; the job's creator only
 * if the project allows `members_may_merge`. Agents are excluded.
 */
export function mayApproveChangeSet(membership: WorkspaceMembership, membersMayMerge: boolean, createdByUserId: string | null): boolean {
  return MANAGER_ROLES.includes(membership.role) || (membersMayMerge && createdByUserId === membership.userId);
}
