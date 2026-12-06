import { ConflictException } from "@nestjs/common";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { Database, Transaction } from "../db/database.module.js";
import { projectAgents, projectTeams, users, workspaceMembers } from "../db/schema.js";

/** Lesender Zugriff: die Datenbank selbst oder eine Transaktion. */
export type HandleExecutor = Database | Transaction;

/**
 * Teams, Agents und Mitglieder des Workspace teilen sich im Projekt einen Namensraum (@mentions, FR-TEAM-05).
 * Liefert die Handles aus `handles`, die dort schon vergeben sind. `ownTeamId` schliesst das Team aus, das gerade
 * bearbeitet wird, damit es seine eigenen Handles behalten kann.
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

/** 409, wenn ein Handle in der Anfrage selbst doppelt vorkommt (Team und seine Agents teilen sich denselben Namensraum). */
export function assertNoRepeatedHandles(handles: readonly string[]): void {
  const seen = new Set<string>();
  for (const handle of handles) {
    if (seen.has(handle)) {
      throw new ConflictException(`Der Handle «${handle}» kommt mehrfach vor. Team und Agents brauchen unterschiedliche Handles.`);
    }
    seen.add(handle);
  }
}

/** 409, wenn eines der Handles im Projekt schon einem anderen Team, Agent oder Mitglied gehört oder doppelt angegeben ist. */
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
    throw new ConflictException(`Der Handle «${duplicate}» ist in diesem Projekt schon vergeben (Team, Agent oder Mitglied).`);
  }
}
