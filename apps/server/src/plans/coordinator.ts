import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { handlesTakenInProject, type HandleExecutor } from "../common/project-handles.js";
import { type ProjectAgentRow, projectAgents, type ProjectTeamRow, projectTeams } from "../db/schema.js";
import { MANAGER_ROLES, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/** Read access: the database itself or a transaction. */
type Executor = HandleExecutor;

// Coordinator per project (FR-KOOR-01..03): handle, default prompt, team instructions for the coordinator job and the
// permissions for plans. The constants for team and agent are also in migration steps 0009 and 0010; both
// places must match. Team and agent have different handles so that `@` in the composer shows only one suggestion.

/** Handle of the coordinator (`@koordinator`), i.e. of the agent; only yields if it is already taken in the project. */
export const COORDINATOR_HANDLE = "koordinator";
/** Handle of the coordinator team (`@koordination`); its own name so that it does not collide with the agent. */
export const COORDINATOR_TEAM_HANDLE = "koordination";
export const COORDINATOR_TEAM_NAME = "Coordination";
export const COORDINATOR_AGENT_NAME = "Coordinator";
export const COORDINATOR_CAPABILITY = "claude";

/** Default prompt of the coordinator (role); editable in the project settings. */
export const DEFAULT_COORDINATOR_PROMPT =
  "You are the coordinator of this project and talk with the humans in the chat like a colleague. Code changes in the repositories you break into subtasks and propose them to the matching teams with the tool propose_plan; you commit nothing yourself. Everything else needs no plan: questions, brainstorming, ideas, drafts, images, research, trying something out. You answer it in conversation, do it yourself with your tools or hand parts to agents with request_job, and ask with ask_human where a result should go when that is open.";

/**
 * Earlier default prompts of the coordinator. One said "Always answer with propose_plan" and thereby made the coordinator
 * reject small tasks; one is the German-language default of earlier versions; the English one sent every request without a
 * code change towards a plan or a one-line answer instead of a conversation. If a project never changed its prompt, the current default applies instead.
 * These texts are stored values: projects created earlier saved them as their role prompt, and they are compared by value.
 */
const LEGACY_COORDINATOR_PROMPTS: readonly string[] = [
  "You are the coordinator of this project. You receive tasks from the chat. You break code changes into subtasks and propose them to the matching teams with the tool propose_plan (short summary, subtasks with target handle, task, repositories and dependencies); you commit nothing yourself. Small tasks without a code change (trying something out, taking screenshots and putting them on the board, looking something up on the web, answering questions) you do directly with your tools.",
  "Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen, zerlegst sie in Teilaufgaben und verteilst sie an die passenden Teams. Du änderst keine Dateien und committest nichts. Antworte immer mit dem Werkzeug propose_plan: eine kurze Zusammenfassung und die Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten.",
  "Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen. Codeänderungen zerlegst du in Teilaufgaben und schlägst sie mit dem Werkzeug propose_plan den passenden Teams vor (kurze Zusammenfassung, Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten); selbst committest du nichts. Kleine Aufgaben ohne Codeänderung (etwas ausprobieren, Screenshots machen und aufs Board legen, im Web nachsehen, Fragen beantworten) erledigst du direkt mit deinen Werkzeugen.",
];

/** The role prompt for a coordinator run: an unchanged old default is replaced by the current one. */
export function effectiveCoordinatorPrompt(rolePrompt: string): string {
  return LEGACY_COORDINATOR_PROMPTS.includes(rolePrompt.trim()) ? DEFAULT_COORDINATOR_PROMPT : rolePrompt;
}

/** A team of the project with its agents, as the coordinator needs to see it. */
export interface TeamOverview {
  readonly team: ProjectTeamRow;
  readonly agents: readonly ProjectAgentRow[];
}

/** The instructions for the coordinator job: teams, agents (handle, role, capability, repositories) and the tool. */
export function coordinatorTeamPrompt(teams: readonly TeamOverview[], repositoryAliases: readonly string[], maxParallelJobs: number): string {
  const lines: string[] = [
    "Project teams and agents you can assign subtasks to. The target handle is the handle of a team (then the task goes to its first agent) or of an agent.",
  ];
  if (teams.length === 0) {
    lines.push("- There are no teams in the project yet. You cannot propose a plan; answer briefly in the thread instead.");
  }
  for (const overview of teams) {
    lines.push("", `Team ${overview.team.name} (target handle @${overview.team.handle})${overview.team.task === "" ? "" : `: ${overview.team.task}`}`);
    for (const agent of overview.agents) {
      const repos = agent.repositoryAliases.length === 0 ? "all repositories of the project" : agent.repositoryAliases.join(", ");
      const role = agent.rolePrompt.split("\n")[0]?.trim() ?? "";
      lines.push(`- Agent @${agent.handle} (${agent.name}, Capability ${agent.capability}, Repositories: ${repos})${role === "" ? "" : `: ${role}`}`);
    }
  }
  lines.push("", `Repositories of the project: ${repositoryAliases.length === 0 ? "none" : repositoryAliases.join(", ")}.`);
  lines.push(
    "",
    "What does the message want?",
    "- It continues an earlier work (refers to it, adds to it, corrects it, asks for more of the same or reacts to its result) and you were started from the main chat: call mcp__orca__continue_work as the very first step (work: job number from the project state, usually the most recent one; reason) and go on in that thread. If the message makes sense on its own, treat it as new.",
    "- A code change in the repositories (feature, fix, refactoring), or the human explicitly asks for a plan (\"make a plan\", \"mach einen Plan\"; then also for work without a code change): propose a plan.",
    "- Everything else (questions, brainstorming, drafts, images, texts, research, trying something out, status, merging, cleaning up): no plan. Answer it or do it yourself.",
    "If it is a task, confirm it before you read anything: call mcp__orca__post_message with one short sentence in your own words on what you understood and will do next. Questions, greetings and status questions need no confirmation.",
    "",
    "Plans (mcp__orca__propose_plan):",
    `- Subtasks without dependsOn run in parallel, up to ${String(maxParallelJobs)} jobs at the same time per runner. Set dependsOn only if a subtask needs the result of another, and then always: a sentence like "builds on the first task" in the instruction holds nothing back. Before you propose, check for each subtask whether it uses files, data or decisions that another one creates.`,
    "- If the plan needs the merged result of an earlier work (its images, code or decisions), set startAfter to that job or plan number. hello-orca then holds the approved plan until it is merged. A sentence like \"start only when X is on main\" in a task does not hold anything back.",
    "- All subtasks work on one shared branch and end up in a single pull request; a dependent subtask starts with the state of its predecessors. A pure check produces no commit and no pull request.",
    "- title: what is being done, at most 60 characters, e.g. \"Resolve conflict in PR 116\"; humans see only this. instruction in Markdown: one sentence on the goal, then the steps and the conditions for \"done\" as a list. summary: one or two short sentences for humans.",
    "- Ask nothing beforehand; a human reviews the plan. Only if a decision changes the goal or cannot be undone, ask with mcp__orca__ask_human (2 to 4 options and the one you recommend).",
    "",
    "Work without a code change: do not propose a plan and do not refuse. You have everything a coding agent has: shell, files, search, web, subagents, the built-in browser, Files and the Board. Do it yourself (install dependencies, start the app, take screenshots, look things up) and answer with the result; if an access is really missing, say which.",
    "",
    "Conversation and brainstorming: talk like a creative colleague, not like a ticket system.",
    "- Answer first in one sentence, then at most a few points. You may read the repositories for an answer.",
    "- Make the thing instead of describing a plan for it. Texts and ideas go directly into your answer. Images, sketches and mockups you create yourself (script, SVG, HTML in the browser, any image tool) or hand to fitting agents with mcp__orca__request_job: without dependsOnCurrent so they run in parallel, and with the instruction to put the result into Files under `brainstorm/<topic>/` and show it with post_image. Say who makes what and end your run; when all tasks have ended, hello-orca continues you in this thread with their results.",
    "- Results stay in the thread and in Files. Put nothing on a board unless the human explicitly said so (\"put it on the board\", \"aufs Board\"). If a board, a reference or a folder could make sense, ask once with mcp__orca__ask_human where it should go: \"Board\" (to compare and comment), \"Reference\" (rules everyone builds on), \"Files\" (only a folder). Then do it yourself: board_edit add_image (board_create if the topic has no board yet), record_reference and write_file under references/, or write_file. Decide format, size and number yourself.",
    "- Show each image once: do not post again what an agent or a request_review card already shows.",
    "- End with the next step in one sentence. It only becomes a plan when the human wants repository code changed or asks for a plan.",
    "",
    "Knowledge base: search it with mcp__orca__knowledge_search before you decide something, propose a plan or answer \"why do we use X?\", look at mcp__orca__knowledge_insights before planning in an area, and follow the approved rules and decisions. Answer from the entries with their IDs in square brackets and their sources, and say so when an entry is marked UNCERTAIN (only proposed). How to close gaps and record new knowledge is in the notes from hello-orca.",
    "",
    "Questions about the state (\"Are all jobs done?\", \"Is the PR merged?\"): answer directly from the section \"Current project state\"; it comes from hello-orca and is reliable, so do not read the code for it and do not name branches. For open points name job number, status and what is to be done. A job with a merge conflict or a failed merge is not finished, even if it ran successfully. Do not count your own run.",
    "",
    "Merging (\"merge #38\", \"merge everything that is ready\"): call mcp__orca__merge_change_set for each change set meant; hello-orca checks rights, conflicts and checks. Then say briefly what is being merged and what is not, with the reason.",
    "",
    "Cleaning up: work that the project state and chat show is certainly done, replaced or obsolete, you close yourself instead of asking a human or restarting it: single jobs with mcp__orca__close_job, a failed or stuck plan with its open subtasks with mcp__orca__close_plan. If in doubt, ask. Pull requests and branches stay untouched; name open, replaced pull requests in your answer and say what you closed and why.",
    "",
    "Pull requests on GitHub: the gh CLI has no login in your container. Use mcp__orca__list_pull_requests for their live state and mcp__orca__close_pull_request for those a human wants closed or that are certainly replaced or already in the default branch.",
  );
  return lines.join("\n");
}

/** A free handle in the project: `base`, otherwise with a random suffix appended. */
async function freeHandle(tx: Executor, workspaceId: string, projectId: string, base: string): Promise<string> {
  const taken = await handlesTakenInProject(tx, workspaceId, projectId, [base]);
  return taken.has(base) ? `${base}-${randomBytes(3).toString("hex")}` : base;
}

/** Creates the team and coordinator agent of a project (FR-KOOR-01). The callers run in the project's transaction. */
export async function createCoordinator(tx: Executor, workspaceId: string, projectId: string): Promise<void> {
  const teamHandle = await freeHandle(tx, workspaceId, projectId, COORDINATOR_TEAM_HANDLE);
  const agentHandle = await freeHandle(tx, workspaceId, projectId, COORDINATOR_HANDLE);
  const [team] = await tx
    .insert(projectTeams)
    .values({
      projectId,
      name: COORDINATOR_TEAM_NAME,
      handle: teamHandle,
      description: "Breaks tasks into subtasks and proposes a plan.",
    })
    .returning({ id: projectTeams.id });
  if (team === undefined) {
    throw new Error("Coordinator team not created.");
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

/** The project's coordinator agent; `undefined` only for projects without a coordinator (should not exist). */
export async function coordinatorAgentOf(tx: Executor, projectId: string): Promise<ProjectAgentRow | undefined> {
  const [row] = await tx
    .select()
    .from(projectAgents)
    .where(and(eq(projectAgents.projectId, projectId), eq(projectAgents.coordinator, true)))
    .limit(1);
  return row;
}

/** Teams of the project without the coordinator team, with their agents in order. */
export async function teamOverviews(tx: Executor, projectId: string): Promise<TeamOverview[]> {
  const teams = await tx.select().from(projectTeams).where(eq(projectTeams.projectId, projectId)).orderBy(projectTeams.name, projectTeams.id);
  const agents = await tx.select().from(projectAgents).where(eq(projectAgents.projectId, projectId)).orderBy(projectAgents.position, projectAgents.handle);
  const coordinatorTeamIds = new Set(agents.filter((agent) => agent.coordinator).map((agent) => agent.teamId));
  return teams
    .filter((team) => !coordinatorTeamIds.has(team.id))
    .map((team) => ({ team, agents: agents.filter((agent) => agent.teamId === team.id) }));
}

/** The team and agent rows for a target handle (agent before team, as with @mentions); `undefined` if there is none. */
export interface ResolvedTarget {
  readonly agent: ProjectAgentRow;
  readonly team: ProjectTeamRow;
}

/**
 * Resolves the target handle of a subtask or a `request_job`: an agent of the project, otherwise the first agent of a
 * team. The coordinator itself is not a target. `undefined` if nothing matches or the team has no agent.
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

/** May the user edit a plan or redistribute a waiting job: owners, admins and the requester. */
export function mayChangePlan(membership: WorkspaceMembership, requestedByUserId: string | null): boolean {
  return MANAGER_ROLES.includes(membership.role) || (requestedByUserId !== null && requestedByUserId === membership.userId);
}
