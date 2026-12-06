import { Inject, Injectable } from "@nestjs/common";
import { extractMentionHandles, type Mention, type MentionCandidate } from "@orca/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module.js";
import { type ProjectAgentRow, projectAgents, type ProjectTeamRow, projectTeams, users, workspaceMembers } from "../db/schema.js";

/** Aufgelöste @mentions einer Nachricht, in der Reihenfolge ihres Auftretens. */
export interface ResolvedMentions {
  readonly mentions: Mention[];
  /** Agents bzw. Teams, auf die Mentions zeigen (gleiche Reihenfolge wie `mentions`). */
  readonly targets: readonly MentionTarget[];
}

export type MentionTarget =
  | { readonly kind: "agent"; readonly agent: ProjectAgentRow; readonly team: ProjectTeamRow }
  | { readonly kind: "team"; readonly team: ProjectTeamRow; readonly agents: readonly ProjectAgentRow[] };

/**
 * Löst `@handle` gegen die Handles im Projekt auf (FR-TEAM-05, FR-CHAT-03): Agents, Teams und Mitglieder des Workspace
 * (Benutzer-Handle, aus dem Anzeigenamen abgeleitet). Bei Gleichheit gewinnt Agent vor Team vor Mitglied; die
 * Eindeutigkeit beim Anlegen von Teams und Agents verhindert solche Doppelungen weitgehend.
 */
@Injectable()
export class MentionsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async resolve(workspaceId: string, projectId: string, body: string): Promise<ResolvedMentions> {
    const handles = extractMentionHandles(body);
    if (handles.length === 0) {
      return { mentions: [], targets: [] };
    }
    const agentRows = await this.db
      .select({ agent: projectAgents, team: projectTeams })
      .from(projectAgents)
      .innerJoin(projectTeams, eq(projectTeams.id, projectAgents.teamId))
      .where(and(eq(projectAgents.projectId, projectId), inArray(projectAgents.handle, handles)));
    const teamRows = await this.db.select().from(projectTeams).where(and(eq(projectTeams.projectId, projectId), inArray(projectTeams.handle, handles)));
    const teamAgents =
      teamRows.length === 0
        ? []
        : await this.db
            .select()
            .from(projectAgents)
            .where(inArray(projectAgents.teamId, teamRows.map((team) => team.id)))
            .orderBy(asc(projectAgents.position), asc(projectAgents.handle));
    const members = await this.db
      .select({ id: users.id, handle: users.handle })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(users.handle, handles)));

    const mentions: Mention[] = [];
    const targets: MentionTarget[] = [];
    for (const handle of handles) {
      const agent = agentRows.find((row) => row.agent.handle === handle);
      const team = teamRows.find((row) => row.handle === handle);
      const member = members.find((row) => row.handle === handle);
      if (agent !== undefined) {
        mentions.push({ kind: "agent", id: agent.agent.id, handle });
        targets.push({ kind: "agent", agent: agent.agent, team: agent.team });
      } else if (team !== undefined) {
        mentions.push({ kind: "team", id: team.id, handle });
        targets.push({ kind: "team", team, agents: teamAgents.filter((candidate) => candidate.teamId === team.id) });
      } else if (member !== undefined) {
        mentions.push({ kind: "user", id: member.id, handle });
      }
    }
    return { mentions, targets };
  }

  /** Vorschläge für die Vervollständigung im Composer: Mitglieder, Teams und Agents des Projekts. */
  async candidates(workspaceId: string, projectId: string): Promise<MentionCandidate[]> {
    const members = await this.db
      .select({ handle: users.handle, name: users.displayName, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(users.displayName));
    const teams = await this.db.select().from(projectTeams).where(eq(projectTeams.projectId, projectId)).orderBy(asc(projectTeams.name));
    const agents = await this.db
      .select({ agent: projectAgents, teamName: projectTeams.name })
      .from(projectAgents)
      .innerJoin(projectTeams, eq(projectTeams.id, projectAgents.teamId))
      .where(eq(projectAgents.projectId, projectId))
      .orderBy(asc(projectAgents.name));
    return [
      ...agents.map((row): MentionCandidate => ({ kind: "agent", handle: row.agent.handle, label: row.agent.name, detail: `Agent im Team ${row.teamName} (${row.agent.capability})` })),
      ...teams.map((team): MentionCandidate => ({ kind: "team", handle: team.handle, label: team.name, detail: "Team" })),
      ...members.map((member): MentionCandidate => ({ kind: "user", handle: member.handle, label: member.name, detail: "Mitglied" })),
    ];
  }
}
