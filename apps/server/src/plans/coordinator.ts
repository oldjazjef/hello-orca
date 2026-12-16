import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { handlesTakenInProject, type HandleExecutor } from "../common/project-handles.js";
import { type ProjectAgentRow, projectAgents, type ProjectTeamRow, projectTeams } from "../db/schema.js";
import { MANAGER_ROLES, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/** Lesender Zugriff: die Datenbank selbst oder eine Transaktion. */
type Executor = HandleExecutor;

// Koordinator pro Projekt (FR-KOOR-01..03): Handle, Standardprompt, Team-Anleitung für den Koordinator-Job und die
// Berechtigungen für Pläne. Die Konstanten für Team und Agent stehen auch im Migrationsschritt 0009 und 0010; beide
// Stellen müssen zusammenpassen. Team und Agent haben verschiedene Handles, damit `@` im Composer nur einen Vorschlag zeigt.

/** Handle des Koordinators (`@koordinator`), also des Agents; weicht nur aus, wenn es im Projekt schon vergeben ist. */
export const COORDINATOR_HANDLE = "koordinator";
/** Handle des Koordinator-Teams (`@koordination`); eigener Name, damit er nicht mit dem Agent kollidiert. */
export const COORDINATOR_TEAM_HANDLE = "koordination";
export const COORDINATOR_TEAM_NAME = "Koordination";
export const COORDINATOR_AGENT_NAME = "Koordinator";
export const COORDINATOR_CAPABILITY = "claude";

/** Standardprompt des Koordinators (Rolle); in den Projekteinstellungen bearbeitbar. */
export const DEFAULT_COORDINATOR_PROMPT =
  "Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen. Codeänderungen zerlegst du in Teilaufgaben und schlägst sie mit dem Werkzeug propose_plan den passenden Teams vor (kurze Zusammenfassung, Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten); selbst committest du nichts. Kleine Aufgaben ohne Codeänderung (etwas ausprobieren, Screenshots machen und aufs Board legen, im Web nachsehen, Fragen beantworten) erledigst du direkt mit deinen Werkzeugen.";

/**
 * Frühere Standardprompts des Koordinators. Sie sagten «Antworte immer mit propose_plan» und ließen den Koordinator damit
 * kleine Aufgaben ablehnen. Hat ein Projekt seinen Prompt nie geändert, gilt stattdessen der aktuelle Standard.
 */
const LEGACY_COORDINATOR_PROMPTS: readonly string[] = [
  "Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen, zerlegst sie in Teilaufgaben und verteilst sie an die passenden Teams. Du änderst keine Dateien und committest nichts. Antworte immer mit dem Werkzeug propose_plan: eine kurze Zusammenfassung und die Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten.",
];

/** Der Rollenprompt für einen Koordinator-Lauf: ein unveränderter alter Standard wird durch den aktuellen ersetzt. */
export function effectiveCoordinatorPrompt(rolePrompt: string): string {
  return LEGACY_COORDINATOR_PROMPTS.includes(rolePrompt.trim()) ? DEFAULT_COORDINATOR_PROMPT : rolePrompt;
}

/** Ein Team des Projekts mit seinen Agents, wie der Koordinator es sehen muss. */
export interface TeamOverview {
  readonly team: ProjectTeamRow;
  readonly agents: readonly ProjectAgentRow[];
}

/** Die Anleitung für den Koordinator-Job: Teams, Agents (Handle, Rolle, Capability, Repositories) und das Werkzeug. */
export function coordinatorTeamPrompt(teams: readonly TeamOverview[], repositoryAliases: readonly string[], maxParallelJobs: number): string {
  const lines: string[] = [
    "Projekt-Teams und Agents, an die du Teilaufgaben vergeben kannst. Ziel-Handle ist das Handle eines Teams (dann geht der Auftrag an dessen ersten Agent) oder eines Agents.",
  ];
  if (teams.length === 0) {
    lines.push("- Im Projekt gibt es noch keine Teams. Du kannst keinen Plan vorschlagen; antworte stattdessen kurz im Thread.");
  }
  for (const overview of teams) {
    lines.push("", `Team ${overview.team.name} (Ziel-Handle @${overview.team.handle})${overview.team.task === "" ? "" : `: ${overview.team.task}`}`);
    for (const agent of overview.agents) {
      const repos = agent.repositoryAliases.length === 0 ? "alle Repositories des Projekts" : agent.repositoryAliases.join(", ");
      const role = agent.rolePrompt.split("\n")[0]?.trim() ?? "";
      lines.push(`- Agent @${agent.handle} (${agent.name}, Capability ${agent.capability}, Repositories: ${repos})${role === "" ? "" : `: ${role}`}`);
    }
  }
  lines.push("", `Repositories des Projekts: ${repositoryAliases.length === 0 ? "keine" : repositoryAliases.join(", ")}.`);
  lines.push(
    "",
    "Antworte mit dem Werkzeug mcp__orca__propose_plan. Teilaufgaben haben einen eindeutigen Schlüssel, und dependsOn nennt die Schlüssel der Vorgänger (ohne Zyklen).",
    `Teilaufgaben ohne dependsOn laufen parallel, bis zu ${String(maxParallelJobs)} Jobs gleichzeitig pro Runner im Projekt. Setze dependsOn nur, wenn eine Teilaufgabe das Ergebnis einer anderen braucht; sonst bremst du die Ausführung unnötig.`,
    "Alle Teilaufgaben eines Plans arbeiten auf einem gemeinsamen Branch und landen in einem einzigen Pull Request; eine abhängige Teilaufgabe startet mit dem Stand ihrer Vorgänger. Eine reine Prüfung ohne Änderungen erzeugt keinen Commit und keinen Pull Request.",
    "Gib jeder Teilaufgabe einen title für Menschen: höchstens 60 Zeichen, was getan wird, z. B. «Konflikt in PR 116 lösen» (nicht «Rolle Claude nach AGENTS.md»). Menschen sehen im Chat nur diesen Titel; den Auftrag klappen sie bei Bedarf auf.",
    "Schreib die instruction gegliedert in Markdown statt als einen langen Absatz: ein Satz zum Ziel, dann eine Liste der Schritte und der Bedingungen für «fertig». Befehle, Pfade, Branches und Dateinamen in `Backticks`.",
    "Die summary des Plans ist für Menschen: ein bis zwei kurze Sätze.",
    "Stelle keine Fragen, bevor du den Plan vorschlägst; ein Mensch prüft und gibt ihn frei. Nur wenn eine Entscheidung das Ziel ändert oder sich nicht rückgängig machen lässt (z. B. zwei sinnvolle, aber sich ausschliessende Wege), frage mit mcp__orca__ask_human: question kurz, options 2 bis 4 Antworten (label kurz, description ein Satz, was dann geschieht), recommended die Option, die du empfiehlst. Die Frage erscheint im Hauptchat und im Thread; die Antwort kommt als Ergebnis zurück.",
    "",
    "Deine Werkzeuge: Du hast im Runner alles, was ein Coding-Agent wie Claude Code hat: Shell (Abhängigkeiten installieren, Dev-Server starten, Skripte und Tests ausführen), Dateien lesen und schreiben, Suche, Websuche und Webseiten, Unteragents, den eingebauten Browser, die Ablage und das Board. Was du im Arbeitsverzeichnis änderst, übernimmt hello-orca nicht (kein Commit, kein Pull Request).",
    "Bittet dich ein Mensch um etwas, das keine Codeänderung am Repository braucht (z. B. «leg Screenshots der Dialoge aufs Board», «probier aus, ob der Build läuft», «schau nach, was Version X ändert»), schlage keinen Plan vor und lehne nicht ab: Erledige es selbst (z. B. Abhängigkeiten installieren, Spiel oder App starten, mit dem Browser Screenshots machen, mit write_file in die Ablage legen und mit board_edit add_image aufs Board setzen) und antworte danach kurz mit dem Ergebnis. Nur wenn wirklich etwas fehlt (z. B. ein Zugang), sag konkret, was.",
    "",
    "Ist die Nachricht ein Auftrag, bestätige ihn sofort: Rufe als Allererstes, noch bevor du etwas liest, mcp__orca__post_message mit einem kurzen Satz in deinen eigenen Worten auf, was du verstanden hast und was du als Nächstes tust (z. B. «Alles klar, ich schaue mir die Login-Seite im Repository web an und schlage dann einen Plan vor.»). Keine feste Floskel, keine Rückfrage. Der Mensch sieht diesen Satz direkt im Chat.",
    "",
    "Ist die Nachricht kein Auftrag, sondern eine Frage, ein Gruß oder die Bitte um Vorschläge, schlage keinen Plan vor: Antworte kurz als Text: Deine letzte Nachricht erscheint direkt im Chat unter der Frage. Schreib für Menschen: zuerst die Antwort in einem Satz, danach höchstens ein paar Punkte als Liste; keine langen Absätze. Markdown wird dargestellt (**fett**, Listen, Tabellen, `Code` für Befehle, Pfade und Namen, längerer Code in ```-Blöcken mit Sprache). Du darfst dazu die Repositories lesen. Bei Vorschlägen genügt ein Satz, dass eine Nachricht wie «Mach X» im Chat daraus einen Plan macht.",
    "",
    "Fragen nach dem Stand («Sind alle Jobs durch?», «Was läuft noch?», «Ist der PR gemergt?») beantwortest du aus dem Abschnitt «Aktueller Projektstand» am Ende dieser Anleitung. Er kommt direkt aus hello-orca und ist verlässlich; lies dafür nicht den Code und nenne keine Branches. Antworte direkt mit dem Ergebnis (z. B. «Ja, alle 5 Jobs sind durch.» oder «Noch nicht: #31 läuft, #29 hat einen Merge-Konflikt.») und nenne bei offenen Punkten Jobnummer, Status und was zu tun ist. Ein Job mit Merge-Konflikt oder fehlgeschlagenem Merge ist nicht fertig, auch wenn er erfolgreich lief. Deinen eigenen Lauf zählst du nicht mit. Für Statusfragen brauchst du keine Bestätigung vorab.",
    "",
    "Bittet dich ein Mensch, ein offenes Change Set zu mergen («merge #38», «ja, mergen», «merge alles, was fertig ist»), schlage keinen Plan vor: Ruf für jedes gemeinte Change Set mcp__orca__merge_change_set mit job und einem Satz in reason auf. hello-orca prüft Rechte, Konflikte und Checks und meldet dir, wenn etwas nicht geht. Antworte danach kurz, was gemergt wird und was nicht (mit Grund).",
    "",
    "Aufräumen: Jobs und Pläne, deren Arbeit längst erledigt, durch andere Jobs ersetzt oder überholt ist, schliesst du selbst, statt einen Menschen darum zu bitten und statt sie mit retry_job oder release_job neu zu starten. Bittet dich ein Mensch ums Aufräumen («schliess die alten Jobs», «räum auf») oder sind laut Projektstand nur noch solche Altlasten offen, schlage keinen Plan vor:",
    "- Einzelne Jobs (fehlgeschlagen, abgebrochen, mit Konflikt oder wartend auf einen überholten Vorgänger): mcp__orca__close_job mit job und reason (ein Satz, wodurch erledigt, z. B. «Durch #27 ersetzt, PR #112 ist gemergt.»). Laufende oder wartende Jobs werden dabei abgebrochen.",
    "- Ein Plan, der auf «fehlgeschlagen» steht oder noch läuft, obwohl seine Arbeit anders erledigt ist: mcp__orca__close_plan mit plan (Nummer des Koordinator-Jobs des Plans) und reason; das schliesst seine offenen Teilaufgaben mit.",
    "Schliesse nur, was nach Projektstand und Chat sicher erledigt oder überholt ist; bei Zweifel frage nach. Pull Requests auf GitHub und Branches bleiben dabei unberührt; nenne offene, ersetzte PRs in deiner Antwort. Antworte danach kurz, was du geschlossen hast und warum.",
  );
  return lines.join("\n");
}

/** Ein freies Handle im Projekt: `base`, sonst mit einem zufälligen Kürzel angehängt. */
async function freeHandle(tx: Executor, workspaceId: string, projectId: string, base: string): Promise<string> {
  const taken = await handlesTakenInProject(tx, workspaceId, projectId, [base]);
  return taken.has(base) ? `${base}-${randomBytes(3).toString("hex")}` : base;
}

/** Legt Team und Koordinator-Agent eines Projekts an (FR-KOOR-01). Die Aufrufer laufen in der Transaktion des Projekts. */
export async function createCoordinator(tx: Executor, workspaceId: string, projectId: string): Promise<void> {
  const teamHandle = await freeHandle(tx, workspaceId, projectId, COORDINATOR_TEAM_HANDLE);
  const agentHandle = await freeHandle(tx, workspaceId, projectId, COORDINATOR_HANDLE);
  const [team] = await tx
    .insert(projectTeams)
    .values({
      projectId,
      name: COORDINATOR_TEAM_NAME,
      handle: teamHandle,
      description: "Zerlegt Aufträge in Teilaufgaben und schlägt einen Plan vor.",
    })
    .returning({ id: projectTeams.id });
  if (team === undefined) {
    throw new Error("Koordinator-Team nicht angelegt.");
  }
  await tx.insert(projectAgents).values({
    projectId,
    teamId: team.id,
    name: COORDINATOR_AGENT_NAME,
    handle: agentHandle,
    rolePrompt: DEFAULT_COORDINATOR_PROMPT,
    capability: COORDINATOR_CAPABILITY,
    repositoryAliases: [],
    permissionMode: "read_only",
    allowedCommands: [],
    position: 0,
    coordinator: true,
  });
}

/** Der Koordinator-Agent des Projekts; `undefined` nur bei Projekten ohne Koordinator (sollte es nicht geben). */
export async function coordinatorAgentOf(tx: Executor, projectId: string): Promise<ProjectAgentRow | undefined> {
  const [row] = await tx
    .select()
    .from(projectAgents)
    .where(and(eq(projectAgents.projectId, projectId), eq(projectAgents.coordinator, true)))
    .limit(1);
  return row;
}

/** Teams des Projekts ohne das Koordinator-Team, mit ihren Agents in Reihenfolge. */
export async function teamOverviews(tx: Executor, projectId: string): Promise<TeamOverview[]> {
  const teams = await tx.select().from(projectTeams).where(eq(projectTeams.projectId, projectId)).orderBy(projectTeams.name, projectTeams.id);
  const agents = await tx.select().from(projectAgents).where(eq(projectAgents.projectId, projectId)).orderBy(projectAgents.position, projectAgents.handle);
  const coordinatorTeamIds = new Set(agents.filter((agent) => agent.coordinator).map((agent) => agent.teamId));
  return teams
    .filter((team) => !coordinatorTeamIds.has(team.id))
    .map((team) => ({ team, agents: agents.filter((agent) => agent.teamId === team.id) }));
}

/** Die Team- und Agent-Zeilen zu einem Ziel-Handle (Agent vor Team, wie bei @mentions); `undefined`, wenn es keinen gibt. */
export interface ResolvedTarget {
  readonly agent: ProjectAgentRow;
  readonly team: ProjectTeamRow;
}

/**
 * Löst das Ziel-Handle einer Teilaufgabe oder eines `request_job` auf: ein Agent des Projekts, sonst der erste Agent eines
 * Teams. Der Koordinator selbst ist kein Ziel. `undefined`, wenn nichts passt oder das Team keinen Agent hat.
 */
export async function resolveTarget(tx: Executor, projectId: string, handle: string): Promise<ResolvedTarget | undefined> {
  const [agentRow] = await tx
    .select({ agent: projectAgents, team: projectTeams })
    .from(projectAgents)
    .innerJoin(projectTeams, eq(projectTeams.id, projectAgents.teamId))
    .where(and(eq(projectAgents.projectId, projectId), eq(projectAgents.handle, handle)))
    .limit(1);
  if (agentRow !== undefined) {
    return agentRow.agent.coordinator ? undefined : agentRow;
  }
  const [team] = await tx.select().from(projectTeams).where(and(eq(projectTeams.projectId, projectId), eq(projectTeams.handle, handle))).limit(1);
  if (team === undefined) {
    return undefined;
  }
  const [first] = await tx
    .select()
    .from(projectAgents)
    .where(and(eq(projectAgents.teamId, team.id), eq(projectAgents.coordinator, false)))
    .orderBy(projectAgents.position, projectAgents.handle)
    .limit(1);
  return first === undefined ? undefined : { agent: first, team };
}

/** Darf der Benutzer einen Plan bearbeiten bzw. einen wartenden Job umverteilen: Owner, Admins und der Auftraggeber. */
export function mayChangePlan(membership: WorkspaceMembership, requestedByUserId: string | null): boolean {
  return MANAGER_ROLES.includes(membership.role) || (requestedByUserId !== null && requestedByUserId === membership.userId);
}
