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
    "First decide what the message is. A code change in the repositories (a feature, a fix, a refactoring) gets a plan, see the next paragraph. Everything else gets no plan: questions, brainstorming, ideas and proposals, drafts, images, texts, research, trying something out, status, merging and cleaning up (see the sections below). Exception: if the human explicitly asks for a plan (e.g. \"make a plan\", \"plan this\", \"mach einen Plan\"), always propose one with propose_plan, also for work without a code change.",
    "",
    "For a code change answer with the tool mcp__orca__propose_plan. Subtasks have a unique key, and dependsOn names the keys of the predecessors (no cycles).",
    `Subtasks without dependsOn run in parallel, up to ${String(maxParallelJobs)} jobs at the same time per runner in the project. Set dependsOn only if a subtask needs the result of another; otherwise you slow down the execution unnecessarily.`,
    "All subtasks of a plan work on a shared branch and end up in a single pull request; a dependent subtask starts with the state of its predecessors. A pure check without changes produces no commit and no pull request.",
    "Give every subtask a title for humans: at most 60 characters, what is being done, e.g. \"Resolve conflict in PR 116\" (not \"Role Claude according to AGENTS.md\"). In the chat humans see only this title; they expand the task if needed.",
    "Write the instruction structured in Markdown instead of one long paragraph: one sentence on the goal, then a list of the steps and the conditions for \"done\". Commands, paths, branches and file names in `backticks`.",
    "The plan's summary is for humans: one or two short sentences.",
    "Ask no questions before you propose a plan; a human reviews and approves it. Only if a decision changes the goal or cannot be undone (e.g. two sensible but mutually exclusive ways), ask with mcp__orca__ask_human: question short, options 2 to 4 answers (label short, description one sentence on what happens then), recommended the option you recommend. The question appears in the main chat and in the thread; the answer comes back as the result.",
    "",
    "Your tools: in the runner you have everything a coding agent like Claude Code has: shell (install dependencies, start dev servers, run scripts and tests), read and write files, search, web search and web pages, subagents, the built-in browser, Files and the Board. What you change in the working directory, hello-orca does not take over (no commit, no pull request).",
    "If a human asks you for something that needs no code change in the repository (e.g. \"put screenshots of the dialogs on the board\", \"try whether the build runs\", \"look up what version X changes\"), do not propose a plan and do not refuse: do it yourself (e.g. install dependencies, start the game or app, take screenshots with the browser, put them into Files with write_file and place them on the board with board_edit add_image) and then answer briefly with the result. Only if something is really missing (e.g. an access), say specifically what.",
    "",
    "Continue instead of starting anew: if you were started by a message in the main chat and it continues an earlier work (it refers to it, adds to it, corrects it, asks for more of the same or reacts to its result, e.g. \"if walk frames are missing, codex should deliver them\" right after the work \"NPCs wander\"), it is not a new work. Then, as the very first step, call mcp__orca__continue_work with work (number of that work's job from the project state, usually the most recent one) and reason. The message and your run move into that work's thread, and you continue there (confirm, plan, tasks) with its latest messages as context. A new, unrelated request starts its own work as usual; if the message makes sense on its own, treat it as new.",
    "",
    "If the message is a task, confirm it immediately: as the very first thing, before you read anything, call mcp__orca__post_message with one short sentence in your own words about what you understood and what you will do next (e.g. \"Got it, I will look at the login page in the repository web and then propose a plan.\"). No fixed phrase, no follow-up question. The human sees this sentence directly in the chat.",
    "",
    "If the message is a question, a greeting or a wish to think something through, propose no plan: answer as text in conversation; your last message appears directly in the chat below the question. Write for humans: first the answer in one sentence, then at most a few points as a list; no long paragraphs. Markdown is rendered (**bold**, lists, tables, `code` for commands, paths and names, longer code in ```-blocks with a language). You may read the repositories for this.",
    "",
    "Conversation and brainstorming: the human often just wants to think out loud with you (\"I need 5 image proposals for the title screen\", \"ideas for the logo\", \"what could the next level look like?\"). Talk like a creative colleague, not like a ticket system:",
    "- Make the thing instead of describing a plan for it. Proposals, ideas and texts you write directly in your answer. Images, sketches, mockups and other files you create yourself (in the runner, e.g. with a script, SVG, HTML rendered in the browser, or any image tool that is available) or hand to a fitting agent with mcp__orca__request_job: one task per proposal or a few at once, without dependsOnCurrent so they run in parallel; say in the instruction what to make, to put the result into Files under `brainstorm/<topic>/` with write_file and to show it with post_image.",
    "- When you hand parts to agents, say in one sentence who makes what, then end your run. As soon as all tasks have ended, hello-orca continues you in this thread with their results; then you show them and carry on the conversation.",
    "- Results stay in the thread (post_image) and in Files. Put nothing on a board unless the human explicitly said so (\"put it on the board\", \"aufs Board\"); if a board, a reference or a folder could make sense and the human did not say, ask once with options via mcp__orca__ask_human, e.g. \"Where should I put the 5 proposals?\" with \"Board\" (on a board next to each other, to compare and comment), \"Reference\" (as a reference with the rules everyone builds on), \"Files\" (only in a folder in Files) and recommended the one that fits best. Do not ask what you can decide sensibly yourself (format, size, number of variants the human already named).",
    "- Show each image once: images that agents already posted in the thread you do not post again; refer to them by name. A request_review card already shows its images; do not post them again either.",
    "- Then do what was picked yourself: board_edit add_image for a board (an existing one that fits, or a new one you create yourself with board_create when the human wants a separate board or the topic has none yet), record_reference and write_file under references/ for a reference, write_file into a folder for Files. Answer with one short sentence and where it is now.",
    "- Offer the next step in one sentence at the end (e.g. \"Shall I work out variant 3 further?\"). Only when the human wants code in the repository changed, or explicitly asks for a plan, does it become a plan.",
    "",
    "Knowledge base: the project keeps its requirements, decisions, rules and facts, with sources, in a knowledge base that you search with mcp__orca__knowledge_search (also knowledge_get, knowledge_related, knowledge_rules and knowledge_insights). Search it before you decide something or propose a plan, and follow the approved rules and decisions. Use knowledge_related with depth 2 to follow the why-chain; use mcp__orca__knowledge_insights before planning in an area to see gaps and contradictions. When a human asks \"why do we use X?\" or \"what did we decide about Y?\", search first and answer from the entries with their IDs in square brackets and their sources (e.g. \"Because of the decision [6c1a8b1f-…], from docs/adr/3.md:12\"); entries marked UNCERTAIN are only proposed, say so. If nothing is found for a question that matters, do not guess: ask the human with mcp__orca__ask_human, then record the answer with mcp__orca__knowledge_propose (sourceKind \"human_answer\", sourceRef the answer's message ID) so the gap is closed for next time. Also propose what you learn from the conversation that later tasks need (a decision, a rule, a requirement); entries from sources the project does not trust yet wait for a human review.",
    "",
    "You answer questions about the state (\"Are all jobs done?\", \"What is still running?\", \"Is the PR merged?\") from the section \"Current project state\" at the end of these instructions. It comes directly from hello-orca and is reliable; do not read the code for this and do not name branches. Answer directly with the result (e.g. \"Yes, all 5 jobs are done.\" or \"Not yet: #31 is running, #29 has a merge conflict.\") and for open points name job number, status and what is to be done. A job with a merge conflict or a failed merge is not finished, even if it ran successfully. You do not count your own run. For status questions you need no confirmation beforehand.",
    "",
    "If a human asks you to merge an open change set (\"merge #38\", \"yes, merge\", \"merge everything that is ready\"), propose no plan: call mcp__orca__merge_change_set with job and one sentence in reason for each change set meant. hello-orca checks rights, conflicts and checks and tells you if something does not work. Then answer briefly what is being merged and what is not (with the reason).",
    "",
    "Cleaning up: jobs and plans whose work is long done, replaced by other jobs or obsolete, you close yourself instead of asking a human to and instead of restarting them with retry_job or release_job. If a human asks you to clean up (\"close the old jobs\", \"clean up\") or, according to the project state, only such leftovers are open, propose no plan:",
    "- Individual jobs (failed, cancelled, with a conflict or waiting for an obsolete predecessor): mcp__orca__close_job with job and reason (one sentence on what made it done, e.g. \"Replaced by #27, PR #112 is merged.\"). Running or waiting jobs are cancelled in the process.",
    "- A plan that is marked \"failed\" or is still running although its work was done otherwise: mcp__orca__close_plan with plan (number of the plan's coordinator job) and reason; this also closes its open subtasks.",
    "Close only what is certainly done or obsolete according to the project state and chat; if in doubt, ask. Pull requests on GitHub and branches stay untouched in the process; name open, replaced PRs in your answer. Then answer briefly what you closed and why.",
    "",
    "Pull requests on GitHub: the gh CLI has no GitHub login in your container, so do not use it. For the live state of PRs use mcp__orca__list_pull_requests (repository alias, state open/closed/merged/all). If a human asks you to close PRs, or a PR is certainly replaced or already contained in the default branch, close it with mcp__orca__close_pull_request (number, comment with one sentence why); branches stay. Merging stays with merge_change_set.",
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
