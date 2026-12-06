import { MANAGER_ROLES, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/**
 * Darf der Benutzer den Job abbrechen, erneut starten oder einen Konfliktjob anstossen (FR-JOB-08, FR-JOB-10): Ersteller,
 * Besitzer des Runners sowie Owner und Admins. Agents sind hier nie dabei; sie handeln nicht über HTTP.
 */
export function mayManageJob(membership: WorkspaceMembership, createdByUserId: string | null, runnerOwnerId: string | null): boolean {
  return MANAGER_ROLES.includes(membership.role) || createdByUserId === membership.userId || runnerOwnerId === membership.userId;
}

/**
 * Darf der Benutzer ein Change Set freigeben und mergen (FR-MERGE-03): Owner und Admins immer; der Ersteller des Jobs nur,
 * wenn das Projekt `members_may_merge` erlaubt. Agents sind ausgeschlossen.
 */
export function mayApproveChangeSet(membership: WorkspaceMembership, membersMayMerge: boolean, createdByUserId: string | null): boolean {
  return MANAGER_ROLES.includes(membership.role) || (membersMayMerge && createdByUserId === membership.userId);
}
