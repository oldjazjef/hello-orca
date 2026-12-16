import { ConflictException } from "@nestjs/common";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { Database, Transaction } from "../db/database.module.js";
import { projectAgents, projectTeams, users, workspaceMembers } from "../db/schema.js";

/** Read access: the database itself or a transaction. */
export type HandleExecutor = Database | Transaction;

/**
 * Teams, agents and members of the workspace share one namespace in the project (@mentions, FR-TEAM-05).
 * Returns the handles from `handles` that are already taken there. `ownTeamId` excludes the team that is currently
 * being edited so that it can keep its own handles.
 */
export async function handlesTakenInProject(
  executor: HandleExecutor,
  workspaceId: string,
  projectId: string,
  handles: readonly string[],
  ownTeamId?: string,
): Promise<Set<string>> {
  const taken = new Set<string>();
  const wanted = [...new Set(handles)];
  if (wanted.length === 0) {
    return taken;
  }
  const teams = await executor
    .select({ handle: projectTeams.handle })
    .from(projectTeams)
    .where(and(eq(projectTeams.projectId, projectId), inArray(projectTeams.handle, wanted), ownTeamId === undefined ? undefined : ne(projectTeams.id, ownTeamId)));
  const agents = await executor
    .select({ handle: projectAgents.handle })
    .from(projectAgents)
    .where(and(eq(projectAgents.projectId, projectId), inArray(projectAgents.handle, wanted), ownTeamId === undefined ? undefined : ne(projectAgents.teamId, ownTeamId)));
  const members = await executor
    .select({ handle: users.handle })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(users.handle, wanted)));
  for (const row of [...teams, ...agents, ...members]) {
    taken.add(row.handle);
  }
  return taken;
}

/** 409 if a handle occurs twice in the request itself (a team and its agents share the same namespace). */
export function assertNoRepeatedHandles(handles: readonly string[]): void {
  const seen = new Set<string>();
  for (const handle of handles) {
    if (seen.has(handle)) {
      throw new ConflictException(`The handle "${handle}" occurs more than once. The team and agents need different handles.`);
    }
    seen.add(handle);
  }
}

/** 409 if one of the handles in the project already belongs to another team, agent or member, or is given twice. */
export async function assertProjectHandlesFree(
  executor: HandleExecutor,
  workspaceId: string,
  projectId: string,
  handles: readonly string[],
  ownTeamId?: string,
): Promise<void> {
  assertNoRepeatedHandles(handles);
  const taken = await handlesTakenInProject(executor, workspaceId, projectId, handles, ownTeamId);
  const duplicate = handles.find((handle) => taken.has(handle));
  if (duplicate !== undefined) {
    throw new ConflictException(`The handle "${duplicate}" is already taken in this project (team, agent or member).`);
  }
}
