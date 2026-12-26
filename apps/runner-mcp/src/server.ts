import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type AgentSocketOutcome,
  type AgentSocketResult,
  AskHumanFields,
  AskHumanInput,
  BOARD_OPS_MAX,
  boardAuthorLabel,
  BoardCreateInput,
  BoardEditInput,
  BoardReadInput,
  BoardSelector,
  BoardViewToolInput,
  type ChatMessage,
  detectImageType,
  IMAGE_MAX_BYTES,
  KnowledgeDocumentReadInput,
  KnowledgeDocumentsInput,
  KnowledgeFlagInput,
  KnowledgeGetInput,
  KnowledgeProposeInput,
  KnowledgeRelatedInput,
  KnowledgeInsightsInput,
  KnowledgeLinkInput,
  KnowledgeRulesInput,
  KnowledgeSearchInput,
  knowledgeBriefText,
  type KnowledgeInsightsResult,
  type KnowledgeRelatedItem,
  ListFilesInput,
  MemoryWriteInput,
  PostImageToolInput,
  PostMessageInput,
  type ProjectFile,
  ReadFileToolInput,
  WriteFileToolInput,
  ProposePlanInput,
  ReadMessagesInput,
  RequestJobInput,
  ReportBlockedInput,
  ClosePlanInput,
  ContinueWorkInput,
  DeleteScheduleInput,
  SaveScheduleFields,
  SaveScheduleInput,
  CloseJobInput,
  MergeChangeSetInput,
  ReleaseJobInput,
  RetryJobInput,
  ListPullRequestsInput,
  ClosePullRequestInput,
  ReadReferenceToolInput,
  RecordReferenceFields,
  RequestReviewInput,
  reviewTextForAgent,
  DeleteFileInput,
} from "@orca/protocol";
import type { AgentCaller } from "./socket-client.js";
import { listReferences, readReference, recordReference } from "./references.js";
import { z } from "zod";

/** Name of the server as Claude sees it in `mcp__<name>__<tool>` (see `ORCA_MCP_SERVER` in the host). */
export const RUNNER_MCP_NAME = "orca";
export const RUNNER_MCP_VERSION = "0.1.0";

/** Folder under /tmp into which `read_file` writes when no target is given. */
export const DEFAULT_READ_DIR = join(tmpdir(), "orca-files");

/** Groups of tools that harness plugins switch on or off. */
export type ToolGroup = "scratchpad" | "board" | "memory";

const TOOL_GROUPS: Readonly<Record<string, ToolGroup>> = {
  list_files: "scratchpad",
  read_file: "scratchpad",
  write_file: "scratchpad",
  delete_file: "scratchpad",
  list_references: "scratchpad",
  read_reference: "scratchpad",
  record_reference: "scratchpad",
  request_review: "scratchpad",
  board_read: "board",
  board_view: "board",
  board_edit: "board",
  board_create: "board",
  memory_write: "memory",
};

/** Reads `ORCA_MCP_GROUPS` (comma-separated); without it (old configurations) Files and Board count as on, memory as off. */
export function parseToolGroups(value: string | undefined): readonly ToolGroup[] {
  if (value === undefined) {
    return ["scratchpad", "board"];
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry): entry is ToolGroup => entry === "scratchpad" || entry === "board" || entry === "memory");
}

export interface RunnerMcpOptions {
  /** Which tool groups are offered (`ORCA_MCP_GROUPS`); without it Files and Board. */
  readonly groups?: readonly ToolGroup[] | undefined;
  /** Staging folder of Files in the container (`ORCA_MCP_FILES_DIR`); without it Files is not available. */
  readonly filesDir?: string | undefined;
  /** Base for relative paths (working directory of the agent). */
  readonly cwd?: string;
  /** Job number (`ORCA_MCP_JOB`); names the author of entries that `record_reference` writes. */
  readonly jobNumber?: number | undefined;
}

/**
 * The runner's MCP server (FR-MCP-01): provides Claude with the hello-orca tools. It holds no credentials and no
 * state; every call is passed on to the host via `caller`. The input schemas are the same Zod schemas as in the
 * protocol so that host, server and this MCP server have the same shape.
 *
 * For Files the MCP server copies files between the container and the staging folder (`filesDir`, a
 * mount of the host); the host transfers them over HTTP. The bytes never go through the socket.
 */
export function createRunnerMcpServer(caller: AgentCaller, options: RunnerMcpOptions = {}): McpServer {
  const cwd = options.cwd ?? process.cwd();
  const server = new McpServer({ name: RUNNER_MCP_NAME, version: RUNNER_MCP_VERSION });
  /** Tools that belong to a group; after registering, the groups the plugin does not offer are switched off. */
  const tools = new Map<string, RegisteredTool>();

  server.registerTool(
    "post_message",
    {
      title: "Write message",
      description: "Writes a message into this task's thread in the hello-orca chat. For interim states and results that humans should see.",
      inputSchema: PostMessageInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "post_message", input })),
  );

  server.registerTool(
    "post_image",
    {
      title: "Show image",
      description:
        "Shows an image (PNG, JPEG, GIF, WebP, at most 4 MB) with an optional caption in this task's thread, e.g. a screenshot. path is absolute or relative to the working directory. Post each image once; it does not go on a board (use board_edit add_image for that, and only when a human asked for it). Images you submit with request_review are shown on the review card; do not post them again.",
      inputSchema: PostImageToolInput.shape,
    },
    async (input) => toToolResult(await postImage(caller, input)),
  );

  server.registerTool(
    "ask_human",
    {
      title: "Ask a human",
      description:
        "Asks the humans of the project a question and waits for the answer. The question appears in this task's thread and in the main chat; it can be answered in either place. With options you give 2 to 4 answers (label: short title, at most 80 characters; description: one sentence on what happens then), with recommended the index (from 0) of the option you recommend. Humans can still answer freely. The answer (chosen option and/or free text) comes back as the result of this tool. Only use when you cannot continue working without an answer, e.g. for a decision that changes the goal.",
      inputSchema: AskHumanFields.shape,
    },
    async (input) => {
      const parsed = AskHumanInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "ask_human", input: parsed.data }));
    },
  );

  server.registerTool(
    "read_messages",
    {
      title: "Read chat history",
      description:
        "Reads messages of the project: scope \"thread\" the thread of this task, scope \"main\" the chat the task comes from (main chat or a separate chat; for a fork including the inherited history). With mentionsMe only messages that mention you. With before further, older pages. Only use when needed.",
      inputSchema: ReadMessagesInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "read_messages", input })),
  );

  server.registerTool(
    "knowledge_search",
    {
      title: "Search knowledge",
      description:
        "Searches the project's knowledge base (requirements, decisions, rules, facts, content, concepts) with full-text search. It covers what this project sees: its own knowledge, its workspace's, the instance's and what other projects share. Search BEFORE you make a decision or an assumption. Entries marked UNCERTAIN are proposed and not yet reviewed by a human: use them as hints, not as facts. Cite the entry IDs in your answers.",
      inputSchema: KnowledgeSearchInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_search", input })),
  );

  server.registerTool(
    "knowledge_get",
    {
      title: "Read knowledge entry",
      description: "Shows one knowledge entry completely: text, status, validity, sources and what superseded it. id comes from knowledge_search, knowledge_rules or knowledge_related.",
      inputSchema: KnowledgeGetInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_get", input })),
  );

  server.registerTool(
    "knowledge_related",
    {
      title: "Related knowledge",
      description:
        "Shows the entries an entry is related to (justifies, implements, supersedes, contradicts, depends_on, concerns, similar_to), in both directions by default. Use it to see why a rule exists or what a decision affects. depth 1 (default) lists the direct neighbours; depth 2 or 3 also follows their relations, with the path to each entry and a shortened text: use it to follow a why-chain (a rule, its decision, the requirement behind it) or to see what a change would affect further away. Narrow with kinds, direction (\"in\": relations pointing at the entry) and limit.",
      inputSchema: KnowledgeRelatedInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_related", input })),
  );

  server.registerTool(
    "knowledge_insights",
    {
      title: "Knowledge insights",
      description:
        "Shows what the knowledge graph of this project says about its state: gaps (requirements nobody implements, decisions without a reason, concepts without a rule or fact), contradictions, stale entries, clusters and bridges between projects. topic narrows it to the matching entries and their clusters. Use it BEFORE you plan or change something in an area, so that you see gaps and contradictions first.",
      inputSchema: KnowledgeInsightsInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_insights", input })),
  );

  server.registerTool(
    "knowledge_rules",
    {
      title: "Rules and decisions",
      description: "Lists the approved rules and decisions that apply to this project, optionally about a topic (e.g. \"naming\", \"database\"). Check them before you start work on that topic and follow them.",
      inputSchema: KnowledgeRulesInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_rules", input })),
  );

  server.registerTool(
    "knowledge_propose",
    {
      title: "Propose knowledge",
      description:
        "Records something worth keeping as a knowledge entry: a requirement, decision, rule, fact, piece of content or concept. Search first (knowledge_search) and do not duplicate. One statement per entry, with a short title and a body that says what holds and why. sourceKind says where it comes from: \"repo_file\" (sourceRef: path and line), \"human_answer\" (a human answered your question; sourceRef: the answer's message ID) or \"job\" (your own finding). Entries from sources the project trusts are approved at once, all others wait for a human review. Use relatesTo to connect it with existing entries. Never put secrets into an entry.",
      inputSchema: KnowledgeProposeInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_propose", input })),
  );

  server.registerTool(
    "knowledge_link",
    {
      title: "Link work to knowledge",
      description:
        "Attaches your work to an existing knowledge entry of this project (usually a requirement or decision) so that the chain requirement, decision, plan, job, pull request and test can be followed. kind \"job\" (default ref: this job), \"plan\", \"pull_request\" (ref: number or URL) or \"test\" (ref: test file path, with line). Call it when you implemented a requirement, opened a pull request for it or wrote a test for it. entryId comes from knowledge_search, knowledge_rules or knowledge_related.",
      inputSchema: KnowledgeLinkInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_link", input })),
  );

  server.registerTool(
    "knowledge_documents",
    {
      title: "Documents from knowledge sources",
      description:
        "Lists documents that connectors (Confluence, Jira, websites, Obsidian vaults, MCP servers) brought into this project: by default the ones assigned to this job (new or changed since they were last read), with since (ISO time) everything that changed after it. Read a document with knowledge_document_read.",
      inputSchema: KnowledgeDocumentsInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_documents", input })),
  );

  server.registerTool(
    "knowledge_document_read",
    {
      title: "Read a source document",
      description:
        "Reads one document of a knowledge source (id from knowledge_documents) as Markdown text, with its links and metadata. Long documents come in parts: call again with offset = nextOffset. To record what you learn, call knowledge_propose with sourceKind \"document\" and the sourceRef given here; Jira stories and requirements usually become requirements. Links between documents ([[wikilinks]], issue links) can become relatesTo relations.",
      inputSchema: KnowledgeDocumentReadInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_document_read", input })),
  );

  server.registerTool(
    "knowledge_flag",
    {
      title: "Flag outdated knowledge",
      description:
        "Knowledge maintenance: marks an approved entry as probably outdated, with the reason (what its sources say now). A human decides. If you proposed a replacement with knowledge_propose (supersedes), pass its ID as replacementId. Do not flag entries without checking their sources.",
      inputSchema: KnowledgeFlagInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "knowledge_flag", input })),
  );

  server.registerTool(
    "request_job",
    {
      title: "Task for a team",
      description:
        "Assigns a task to another team or agent of the project (target: handle without @). title is a short title for humans (at most 60 characters, e.g. \"Resolve conflict in PR 116\"), instruction the structured task in Markdown. The task runs as its own job and belongs to the human who triggered the current task. With dependsOnCurrent it only starts once your task has succeeded. At most 10 tasks per job, at most 3 levels. If you are the coordinator, hello-orca continues you in the same thread with the results once all tasks you placed have ended.",
      inputSchema: RequestJobInput.shape,
    },
    async (input) => {
      const parsed = RequestJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "request_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "report_blocked",
    {
      title: "End as blocked",
      description:
        "Call this when you cannot do your task, for example because something it builds on is missing or not merged yet, or an access or input is not there. Your job then ends as failed with your reason, and jobs and plan steps waiting for it do not start. Do not use it when the task is done, or when a human can unblock you right now (ask_human). Finish your answer right after the call.",
      inputSchema: ReportBlockedInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "report_blocked", input })),
  );

  server.registerTool(
    "propose_plan",
    {
      title: "Propose plan",
      description:
        "Coordinator only: proposes a plan to the project. tasks are 1 to 20 tasks with a unique key, target (handle of a team or agent), title (short title for humans, at most 60 characters), instruction (structured in Markdown), optional repositories and dependsOn (keys of the predecessors, without cycles). startAfter (optional) lists numbers of earlier jobs or plans that must be merged before this plan starts; the approved plan waits until then, so never write such a condition only into a task text. The plan is shown in the chat and executed after a human approves it.",
      inputSchema: ProposePlanInput.shape,
    },
    async (input) => {
      const parsed = ProposePlanInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "propose_plan", input: parsed.data }));
    },
  );

  server.registerTool(
    "retry_job",
    {
      title: "Restart failed job",
      description:
        "Coordinator only: restarts a failed or cancelled job (job: number without #). With instruction you replace the task with an adjusted one (e.g. with a note about the cause of the failure), with target you hand it to another team or agent. The new attempt works on the same branch; jobs and plan steps waiting for the old job then wait for the new one.",
      inputSchema: RetryJobInput.shape,
    },
    async (input) => {
      const parsed = RetryJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "retry_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "release_job",
    {
      title: "Release waiting job",
      description:
        "Coordinator only: a waiting job (job) hangs on a failed predecessor whose work another job has meanwhile done or which is no longer needed. from names the predecessor (without it all failed and cancelled ones), replaceWith the job it should build on instead. Afterwards the job is scheduled again.",
      inputSchema: ReleaseJobInput.shape,
    },
    async (input) => {
      const parsed = ReleaseJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "release_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "close_job",
    {
      title: "Close job",
      description:
        "Coordinator only: closes a job whose work is done, replaced by another job or no longer needed, without restarting it (job: number without #, reason: one sentence for humans, e.g. \"Replaced by #27, PR #112 is merged.\"). If the job is still running or waiting, it is cancelled. Failed and cancelled jobs as well as successful ones with an open change set (e.g. conflict) count as done afterwards and are no longer merged automatically. The result names jobs that wait for it: you release them with release_job or close them as well.",
      inputSchema: CloseJobInput.shape,
    },
    async (input) => {
      const parsed = CloseJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "close_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "close_plan",
    {
      title: "Close plan",
      description:
        "Coordinator only: closes a plan whose work was done another way or is obsolete, e.g. a plan on \"failed\" although all parts were done differently (plan: number of the coordinator job that proposed the plan, without #; reason: one sentence for humans). Open, waiting and failed tasks are closed with it (running ones cancelled), successful ones remain. Nothing is restarted.",
      inputSchema: ClosePlanInput.shape,
    },
    async (input) => {
      const parsed = ClosePlanInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "close_plan", input: parsed.data }));
    },
  );

  server.registerTool(
    "continue_work",
    {
      title: "Continue an earlier work",
      description:
        "Coordinator only, for a run started by a message in the main chat: if the message continues an earlier work (it refers to it, adds to it or asks for more of the same, e.g. \"if walk frames are missing, codex should deliver them\" right after the work \"NPCs wander\"), call this first, before anything else (work: number of a job of that work, without #; reason: one sentence). The human's message and your run move into that work's thread, and you continue there as a step of that work instead of opening a new one. The result lists the latest messages of that thread as context.",
      inputSchema: ContinueWorkInput.shape,
    },
    async (input) => {
      const parsed = ContinueWorkInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "continue_work", input: parsed.data }));
    },
  );

  server.registerTool(
    "save_schedule",
    {
      title: "Save schedule",
      description:
        "Coordinator only, and only if the project allows it (see the project state): creates a recurring job that hello-orca starts by itself, or changes one (with id from the project state). title: short name; instruction: the task, like a chat message; target: handle of an agent or team without @; either cron (five fields in timezone, e.g. \"0 3 * * *\" = 03:00 daily, \"0 7 * * 1-5\" = 07:00 on weekdays) or everyMinutes (at least 5). timezone: IANA name (default Europe/Zurich). overlap: skip (default; leave a run out while the previous one is busy), queue (start it afterwards) or parallel. enabled: false to switch it off. Use it when humans ask for regular work (e.g. \"check the dependencies every night\"), not for one-off tasks.",
      inputSchema: SaveScheduleFields.shape,
    },
    async (input) => {
      const parsed = SaveScheduleInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "save_schedule", input: parsed.data }));
    },
  );

  server.registerTool(
    "delete_schedule",
    {
      title: "Delete schedule",
      description: "Coordinator only, and only if the project allows it: deletes a recurring job (id from the project state). Runs that already started are not affected.",
      inputSchema: DeleteScheduleInput.shape,
    },
    async (input) => {
      const parsed = DeleteScheduleInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "delete_schedule", input: parsed.data }));
    },
  );

  server.registerTool(
    "list_pull_requests",
    {
      title: "List pull requests",
      description:
        "Lists pull requests of one of the job's repositories on GitHub, live (state: open, closed, merged or all; default open). Use this instead of the gh CLI, which has no GitHub login in your container. repository: alias of the repository; may be left out if the job has only one.",
      inputSchema: ListPullRequestsInput.shape,
    },
    async (input) => {
      const parsed = ListPullRequestsInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "list_pull_requests", input: parsed.data }));
    },
  );

  server.registerTool(
    "close_pull_request",
    {
      title: "Close pull request",
      description:
        "Closes a pull request of one of the job's repositories on GitHub without merging (number without #); the branch stays and the PR can be reopened. Only close PRs that are obsolete, already contained in the default branch, or that a human asked you to close; say why in comment. To merge, use merge_change_set.",
      inputSchema: ClosePullRequestInput.shape,
    },
    async (input) => {
      const parsed = ClosePullRequestInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "close_pull_request", input: parsed.data }));
    },
  );

  server.registerTool(
    "merge_change_set",
    {
      title: "Merge change set",
      description:
        "Coordinator only: approves the open change set (pull requests) of a job and has it merged (job: number without #, reason: one sentence for humans on why). Allowed if \"Auto-merge\" is on in the project, a human who may approve has assigned you, or a human who may approve already approved the result in words in the work's thread (pass that message's id as approvalMessageId; do not ask again then). hello-orca rejects conflicts and red or running checks. hello-orca reports the result of the merge in the job's thread.",
      inputSchema: MergeChangeSetInput.shape,
    },
    async (input) => {
      const parsed = MergeChangeSetInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "merge_change_set", input: parsed.data }));
    },
  );

  tools.set(
    "board_read",
    server.registerTool(
    "board_read",
      {
        title: "Read board",
        description:
          "Reads a board of the project (a project can have several boards; without board the first one): all elements as JSON with id, kind, position (world coordinates in pixels, y pointing down), content and who created or last changed them (human or agent), plus the latest changes. Element kinds: stroke (freehand, points relative to x/y), shape (rect/ellipse/line/arrow, w/h), text, note (sticky note), image (image from Files), comment (comment with replies). Also lists all boards of the project.",
        inputSchema: BoardReadInput.shape,
      },
      async (input) => {
        const parsed = BoardReadInput.safeParse(input);
        if (!parsed.success) {
          return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
        }
        return toToolResult(await caller.call({ tool: "board_read", input: parsed.data }));
      },
  ),
  );

  tools.set(
    "board_view",
    server.registerTool(
    "board_view",
      {
        title: "View board",
        description:
          "Shows a board of the project as an image (PNG); board = name or ID, without it the board of the given elementIds or the project's first board. Without region and elementIds the whole board; with region {x, y, w, h} a region in world coordinates, with elementIds the surroundings of those elements. Comments appear as pins K1, K2 … With saveTo the PNG is additionally saved at that path in the container.",
        inputSchema: BoardViewToolInput.shape,
      },
      async (input) => viewBoard(caller, options.filesDir, cwd, input),
  ),
  );

  tools.set(
    "board_edit",
    server.registerTool(
    "board_edit",
      {
        title: "Edit board",
        description: BOARD_EDIT_DESCRIPTION,
        inputSchema: {
          board: BoardSelector.optional(),
          ops: z.array(z.record(z.string(), z.unknown())).min(1).max(BOARD_OPS_MAX).describe("Operations, see description"),
        },
      },
      async (input) => {
        const parsed = BoardEditInput.safeParse(input);
        if (!parsed.success) {
          return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" ").slice(0, 1900) });
        }
        return toToolResult(await caller.call({ tool: "board_edit", input: parsed.data }));
      },
  ),
  );

  tools.set(
    "board_create",
    server.registerTool(
    "board_create",
      {
        title: "Create board",
        description:
          "Creates a new, empty board in the project (a project can have several boards, e.g. one per topic like \"Characters\" or \"Building style\"). The name must be unique in the project; if a board with this name already exists, use it instead (board_read lists all boards). Then work on it with board_edit and board_view and board = this name. Create a board yourself when the work needs one; do not ask a human to create it.",
        inputSchema: BoardCreateInput.shape,
      },
      async (input) => {
        const parsed = BoardCreateInput.safeParse(input);
        if (!parsed.success) {
          return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
        }
        return toToolResult(await caller.call({ tool: "board_create", input: parsed.data }));
      },
  ),
  );

  tools.set(
    "memory_write",
    server.registerTool(
      "memory_write",
      {
        title: "Write project memory",
        description:
          "Replaces the project memory: notes that every job of this project gets in its prompt (decisions, conventions, pitfalls, commands). Rewrite the whole text; read the current state in the \"Project memory\" section of the prompt, keep what still applies and delete what is outdated. Coordinator only.",
        inputSchema: MemoryWriteInput.shape,
      },
      async (input) => toToolResult(await caller.call({ tool: "memory_write", input })),
    ),
  );

  tools.set(
    "list_files",
    server.registerTool(
    "list_files",
      {
        title: "List Files",
        description:
          "Lists the files in the project's Files: a shared file storage for all agents and humans of the project (e.g. drafts, images, notes, results for other teams). With prefix only one folder, e.g. \"drafts/\".",
        inputSchema: ListFilesInput.shape,
      },
      async (input) => toToolResult(await caller.call({ tool: "list_files", input })),
  ),
  );

  tools.set(
    "read_file",
    server.registerTool(
    "read_file",
      {
        title: "Fetch file from Files",
        description: `Fetches a file from the project's Files into the container. path is the path in Files; target optionally the target path in the container (without it under ${DEFAULT_READ_DIR}/<path>). Afterwards you can read the file with your normal tools.`,
        inputSchema: ReadFileToolInput.shape,
      },
      async (input) => readFromStore(caller, options.filesDir, cwd, input),
  ),
  );

  tools.set(
    "write_file",
    server.registerTool(
    "write_file",
      {
        title: "Put file into Files",
        description:
          "Puts a file from the container into the project's Files so that other agents and humans see it. source is the file in the container (absolute or relative to the working directory), path the path in Files (e.g. \"drafts/logo-v2.png\"); an existing file with this path is replaced. Folders are created automatically.",
        inputSchema: WriteFileToolInput.shape,
      },
      async (input) => toToolResult(await writeToStore(caller, options.filesDir, cwd, input)),
  ),
  );

  tools.set(
    "delete_file",
    server.registerTool(
      "delete_file",
      {
        title: "Delete file from Files",
        description:
          "Deletes a file from the project's Files by its path. Use it to tidy up: remove drafts you replaced, duplicates, or files a human asked you to remove. Never delete files humans uploaded unless they asked you to. Reference sheets (references/<slug>/reference.json) cannot be deleted. A board element that shows a deleted image stays on the board; remove it with board_edit (op delete) if it should go too.",
        inputSchema: DeleteFileInput.shape,
      },
      async (input) => {
        const parsed = DeleteFileInput.safeParse(input);
        if (!parsed.success) {
          return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
        }
        return toToolResult(await caller.call({ tool: "delete_file", input: parsed.data }));
      },
    ),
  );

  tools.set(
    "list_references",
    server.registerTool(
      "list_references",
      {
        title: "List references",
        description:
          "Lists the project's references: style guides, brands, characters, places, objects, templates… (folders references/<slug>/ in Files) that keep work consistent across tasks. Read one with read_reference before you work on something it applies to.",
        inputSchema: {},
      },
      async () => listReferences(caller, options.filesDir, FILES_UNAVAILABLE),
    ),
  );

  tools.set(
    "read_reference",
    server.registerTool(
      "read_reference",
      {
        title: "Read reference",
        description: `Shows a reference (style guide, brand, character, place, template…): description, fixed rules, palette, the prompt template filled with values, and the reference images. All reference files (images, PDFs, texts…) are also copied to ${DEFAULT_READ_DIR}/references/<slug>/. Follow it strictly for all work it applies to.`,
        inputSchema: ReadReferenceToolInput.shape,
      },
      async (input) => readReference(caller, options.filesDir, DEFAULT_READ_DIR, FILES_UNAVAILABLE, input),
    ),
  );

  tools.set(
    "record_reference",
    server.registerTool(
      "record_reference",
      {
        title: "Record in reference",
        description:
          "Adds to a reference so later tasks know how it came to be: a decision (what and why, e.g. a human's choice in the chat or a review), a new fixed rule, background for its context, or a note for its history (what was made with it, how it turned out). Everything is kept in references/<slug>/reference.json with date and author. Record a decision whenever a human settles something about a reference.",
        inputSchema: RecordReferenceFields.shape,
      },
      async (input) => recordReference(caller, options.filesDir, FILES_UNAVAILABLE, options.jobNumber === undefined ? "Agent" : `Agent (job #${String(options.jobNumber)})`, input),
    ),
  );

  tools.set(
    "request_review",
    server.registerTool(
      "request_review",
      {
        title: "Ask a human to review images",
        description:
          "Shows images from Files (put them there with write_file first) to a human as a review card in the thread and the main chat, next to the reference's images if you name one. The human approves or rejects each image with a comment and marks; you wait for the verdicts, which come back as the result. Rework rejected images and request a new review; do not present unreviewed images as final when they show a reference. The card shows the images: do not also post them with post_image. When the verdicts name a marked copy, fetch it with read_file and look at it; when the answer names attached files, look at them too.",
        inputSchema: RequestReviewInput.shape,
      },
      async (input) => {
        const parsed = RequestReviewInput.safeParse(input);
        if (!parsed.success) {
          return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
        }
        return toToolResult(await caller.call({ tool: "request_review", input: parsed.data }));
      },
    ),
  );

  const enabled = new Set<ToolGroup>(options.groups ?? ["scratchpad", "board"]);
  for (const [name, tool] of tools) {
    const group = TOOL_GROUPS[name];
    if (group !== undefined && !enabled.has(group)) {
      tool.disable();
    }
  }
  return server;
}

/** Description of `board_edit` with the shapes of the operations (the input schema deliberately stays simple). */
const BOARD_EDIT_DESCRIPTION = [
  "Changes a board of the project (board = name or ID; without it the project's first board). ops is a list of operations that apply together or not at all. Coordinates are world coordinates in pixels (y pointing down), colors #rrggbb.",
  "- {op:\"create\", element:{kind:\"note\", x, y, w, h, text, color}} sticky note (colors e.g. #fff3bf, #d3f9d8, #d0ebff)",
  "- {op:\"create\", element:{kind:\"text\", x, y, text, fontSize, color, w?}} text (w = wrap width or null)",
  "- {op:\"create\", element:{kind:\"shape\", shape:\"rect\"|\"ellipse\"|\"line\"|\"arrow\", x, y, w, h, color, size, fill?}} shape; line/arrow from (x,y) to (x+w,y+h)",
  "- {op:\"create\", element:{kind:\"stroke\", x, y, points:[[dx,dy],...], color, size}} freehand stroke",
  "- {op:\"create\", element:{kind:\"comment\", x, y, text}} comment at a spot",
  "- {op:\"create\", element:{kind:\"knowledge\", x, y, entryId, w?, h?}} card of a knowledge entry (entryId from knowledge_search); the server fills in its title and kind",
  "- {op:\"add_image\", path, x, y, w?} image from Files (put it there first with write_file); height by aspect ratio",
  "- {op:\"update\", id, patch:{x?, y?, w?, h?, text?, color?, fill?, size?, fontSize?, resolved?, z?:\"front\"|\"back\"}} move, change, to front/back",
  "- {op:\"delete\", id} delete",
  "- {op:\"reply\", id, text} reply to a comment",
  "Read the board first with board_read and check the result with board_view. Only delete or overwrite work by humans if they asked for it.",
].join("\n");

/** Fetches the board's image, returns it to Claude as an image and saves it in the container on request. */
async function viewBoard(caller: AgentCaller, filesDir: string | undefined, cwd: string, input: BoardViewToolInput): Promise<CallToolResult> {
  const parsed = BoardViewToolInput.safeParse(input);
  if (!parsed.success) {
    return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
  }
  if (filesDir === undefined) {
    return toToolResult({ ok: false, error: FILES_UNAVAILABLE });
  }
  const { saveTo, ...view } = parsed.data;
  const outcome = await caller.call({ tool: "board_view", input: view });
  if (!outcome.ok || outcome.result.tool !== "board_view") {
    return toToolResult(outcome);
  }
  const stagedPath = join(filesDir, outcome.result.staged);
  try {
    const bytes = await readFile(stagedPath);
    let saved = "";
    if (saveTo !== undefined) {
      const target = isAbsolute(saveTo) ? saveTo : resolve(cwd, saveTo);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(stagedPath, target);
      saved = ` Saved at ${target}.`;
    }
    const region = outcome.result.region;
    return {
      content: [
        { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
        {
          type: "text",
          text: `Region x=${String(Math.round(region.x))}, y=${String(Math.round(region.y))}, w=${String(Math.round(region.w))}, h=${String(Math.round(region.h))} (world coordinates), image ${String(outcome.result.width)}×${String(outcome.result.height)} pixels.${saved}`,
        },
      ],
    };
  } catch (error: unknown) {
    return toToolResult({ ok: false, error: `The board image could not be read: ${errorText(error)}` });
  } finally {
    await rm(stagedPath, { force: true });
  }
}

const FILES_UNAVAILABLE = "Files is not available in this runner. The runner must be restarted with a current version of orca-host.";

async function writeToStore(caller: AgentCaller, filesDir: string | undefined, cwd: string, input: WriteFileToolInput): Promise<AgentSocketOutcome> {
  const parsed = WriteFileToolInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }
  if (filesDir === undefined) {
    return { ok: false, error: FILES_UNAVAILABLE };
  }
  const source = isAbsolute(parsed.data.source) ? parsed.data.source : resolve(cwd, parsed.data.source);
  try {
    if (!(await stat(source)).isFile()) {
      return { ok: false, error: `"${source}" is not a file.` };
    }
  } catch {
    return { ok: false, error: `The file "${source}" does not exist.` };
  }
  const staged = randomUUID();
  const stagedPath = join(filesDir, staged);
  try {
    await copyFile(source, stagedPath);
  } catch (error: unknown) {
    return { ok: false, error: `The file could not be staged: ${errorText(error)}` };
  }
  const outcome = await caller.call({ tool: "write_file", input: { path: parsed.data.path, staged } });
  // The host removes the file after the upload; on an abort the MCP server cleans up.
  await rm(stagedPath, { force: true });
  return outcome;
}

async function readFromStore(caller: AgentCaller, filesDir: string | undefined, cwd: string, input: ReadFileToolInput): Promise<CallToolResult> {
  const parsed = ReadFileToolInput.safeParse(input);
  if (!parsed.success) {
    return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
  }
  if (filesDir === undefined) {
    return toToolResult({ ok: false, error: FILES_UNAVAILABLE });
  }
  const outcome = await caller.call({ tool: "read_file", input: { path: parsed.data.path } });
  if (!outcome.ok || outcome.result.tool !== "read_file") {
    return toToolResult(outcome);
  }
  const stagedPath = join(filesDir, outcome.result.staged);
  const requested = parsed.data.target;
  const target = requested === undefined ? join(DEFAULT_READ_DIR, ...parsed.data.path.split("/")) : isAbsolute(requested) ? requested : resolve(cwd, requested);
  try {
    await mkdir(dirname(target), { recursive: true });
    await copyFile(stagedPath, target);
  } catch (error: unknown) {
    return toToolResult({ ok: false, error: `The file could not be written to "${target}": ${errorText(error)}` });
  } finally {
    await rm(stagedPath, { force: true });
  }
  return { content: [{ type: "text", text: `File "${outcome.result.file.path}" (${describeFile(outcome.result.file)}) is now in ${target}.` }] };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads the image file, checks size and type (by the magic bytes) and sends it as Base64 to the host. */
async function postImage(caller: AgentCaller, input: PostImageToolInput): Promise<AgentSocketOutcome> {
  const path = resolve(input.path);
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      return { ok: false, error: `"${input.path}" is not a file.` };
    }
    const tooLarge = imageSizeError(info.size);
    if (tooLarge !== undefined) {
      return { ok: false, error: tooLarge };
    }
    const bytes = await readFile(path);
    // The file may have grown between stat and read.
    const tooLargeNow = imageSizeError(bytes.byteLength);
    if (tooLargeNow !== undefined) {
      return { ok: false, error: tooLargeNow };
    }
    const mimeType = detectImageType(bytes);
    if (mimeType === undefined) {
      return { ok: false, error: `"${input.path}" is not an image. Allowed are PNG, JPEG, GIF and WebP.` };
    }
    return await caller.call({
      tool: "post_image",
      input: { data: bytes.toString("base64"), mimeType, fileName: basename(path).slice(0, 200) || "image", caption: input.caption },
    });
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") {
      return { ok: false, error: `The file "${input.path}" does not exist.` };
    }
    return { ok: false, error: `The file "${input.path}" could not be read.` };
  }
}

/** Error message if the file is too large; otherwise `undefined`. */
function imageSizeError(sizeBytes: number): string | undefined {
  return sizeBytes > IMAGE_MAX_BYTES ? `The image is larger than ${String(IMAGE_MAX_BYTES / 1024 / 1024)} MB.` : undefined;
}

/** Translates a result of the host into a tool response; errors come as `isError` with the English message. */
export function toToolResult(outcome: AgentSocketOutcome): CallToolResult {
  if (!outcome.ok) {
    return { isError: true, content: [{ type: "text", text: outcome.error }] };
  }
  return { content: [{ type: "text", text: describeResult(outcome.result) }] };
}

/** A related entry; further than one relation with the path from the start. */
function relatedText(item: KnowledgeRelatedItem): string {
  const step = `${item.direction === "out" ? "this -> " : "this <- "}${item.kind}:`;
  const head = item.depth === 1 ? step : `depth ${String(item.depth)}, path ${item.path.map((part) => `[${part.fromId}] ${part.kind} [${part.toId}]`).join("; ")}:`;
  return `${head}\n${knowledgeBriefText(item.entry)}`;
}

function insightsText(result: KnowledgeInsightsResult): string {
  const section = (title: string, lines: readonly string[] | undefined): string[] => (lines === undefined ? [] : [`${title}: ${lines.length === 0 ? "none" : `\n${lines.join("\n")}`}`]);
  return [
    ...(result.matched === null ? [] : [`${String(result.matched)} entries match the topic.`]),
    ...section("Gaps", result.gaps?.map((gap) => `- [${gap.entryId}] ${gap.kind} "${gap.title}": ${gap.reason}`)),
    ...section("Contradictions", result.contradictions?.map((pair) => `- [${pair.aId}] "${pair.aTitle}" contradicts [${pair.bId}] "${pair.bTitle}"`)),
    ...section("Stale", result.stale?.map((entry) => `- [${entry.entryId}] "${entry.title}", last confirmed ${entry.lastConfirmed}`)),
    ...section("Clusters", result.clusters?.map((cluster) => `- ${String(cluster.id)} "${cluster.label}": ${String(cluster.size)} entries, density ${String(cluster.density)}`)),
    ...section("Bridges", result.bridges?.map((bridge) => `- [${bridge.entryId}] "${bridge.title}": ${bridge.reason}`)),
    ...(result.truncated ? ["Lists are cut; raise limit or name a topic."] : []),
  ].join("\n");
}

/** Readable text for the result of a tool; `read_messages` returns JSON so that Claude sees the fields exactly. */
export function describeResult(result: AgentSocketResult): string {
  switch (result.tool) {
    case "post_message":
      return `Message saved (ID ${result.messageId}).`;
    case "post_image":
      return `Image saved (message ${result.messageId}).`;
    case "ask_human":
      return `Answer from ${result.author ?? "a human"}:\n${result.answer}`;
    case "request_review":
      return result.images === null
        ? `Answer from ${result.author ?? "a human"} (no verdicts per image):\n${result.comment ?? ""}`
        : `Verdicts from ${result.author ?? "a human"}:\n${reviewTextForAgent(result.images, result.comment)}`;
    case "read_messages":
      return JSON.stringify({ messages: result.messages.map(compactMessage), nextCursor: result.nextCursor }, null, 2);
    case "knowledge_search":
      return result.entries.length === 0
        ? "Nothing found in the knowledge base. If the question matters, ask a human with ask_human and record the answer with knowledge_propose (sourceKind human_answer)."
        : `${String(result.total)} match(es), showing ${String(result.entries.length)}:\n\n${result.entries.map(knowledgeBriefText).join("\n\n")}`;
    case "knowledge_get":
      return `${knowledgeBriefText(result.entry)}\nValid from: ${result.entry.validFrom ?? "-"}; until: ${result.entry.validUntil ?? "-"}${result.entry.supersededBy === null ? "" : `; superseded by ${result.entry.supersededBy}`}`;
    case "knowledge_related":
      return result.related.length === 0
        ? "No related entries."
        : `${result.related.map(relatedText).join("\n\n")}${result.truncated ? "\n\nMore entries exist; narrow with kinds or direction, or raise limit." : ""}`;
    case "knowledge_insights":
      return insightsText(result);
    case "knowledge_rules":
      return result.entries.length === 0 ? "No approved rules or decisions found." : result.entries.map(knowledgeBriefText).join("\n\n");
    case "knowledge_propose":
      return !result.created
        ? `The knowledge base already has this entry (ID ${result.id}, status ${result.status}).`
        : `Entry saved (ID ${result.id}). ${result.status === "approved" ? "It is approved." : "It waits for a human review."}${result.redacted.length === 0 ? "" : ` Secrets were replaced by [redacted]: ${result.redacted.join(", ")}.`}`;
    case "knowledge_documents":
      return result.documents.length === 0
        ? "No documents."
        : result.documents.map((document) => `[${document.id}] ${document.state}${document.requirementHint ? " (requirement hint)" : ""}: ${document.title} (${document.sourceName}, ${String(document.chars)} characters, changed ${document.changedAt})${document.url === null ? "" : ` ${document.url}`}`).join("\n");
    case "knowledge_document_read":
      return [
        `${result.title}${result.url === null ? "" : ` <${result.url}>`}`,
        `sourceKind "document", sourceRef "${result.ref}"${result.requirementHint ? "; this is a requirement hint (e.g. a Jira story)" : ""}`,
        result.labels.length === 0 ? "" : `Labels: ${result.labels.join(", ")}`,
        Object.keys(result.extra).length === 0 ? "" : `Metadata: ${Object.entries(result.extra).map(([key, value]) => `${key}=${value}`).join("; ")}`,
        result.links.length === 0 ? "" : `Links: ${result.links.slice(0, 30).map((link) => `${link.kind} ${link.target}${link.title === undefined || link.title === link.target ? "" : ` (${link.title})`}`).join("; ")}`,
        "",
        result.text,
        result.nextOffset === null ? "" : `\n[Part of ${String(result.totalChars)} characters; read on with offset ${String(result.nextOffset)}.]`,
      ]
        .filter((line, index) => line !== "" || index === 5)
        .join("\n");
    case "knowledge_flag":
      return result.flagged ? `Entry ${result.entryId} flagged for a human review.${result.linkedReplacement ? " The replacement was linked with a supersedes relation." : ""}` : `Entry ${result.entryId} was already flagged.`;
    case "knowledge_link":
      return result.created ? `Linked ${result.kind} ${result.ref} to entry ${result.entryId}.` : `Entry ${result.entryId} already has ${result.kind} ${result.ref}.`;
    case "request_job":
      return `Task #${String(result.jobNumber)} created (ID ${result.jobId}).`;
    case "report_blocked":
      return "Recorded: this job ends as blocked. Say briefly what is missing and finish.";
    case "propose_plan":
      return result.status === "proposed"
        ? `Plan saved (ID ${result.planId}). It is waiting for approval by a human in the chat.`
        : `Plan saved (ID ${result.planId}) and started.`;
    case "retry_job":
      return `New attempt of #${String(result.jobNumber)} created (ID ${result.jobId}).`;
    case "release_job":
      return result.waitingFor.length === 0
        ? `Job #${String(result.jobNumber)} is no longer waiting for anything and will be scheduled.`
        : `Job #${String(result.jobNumber)} is now still waiting for ${result.waitingFor.map((number) => `#${String(number)}`).join(", ")}.`;
    case "close_job": {
      const done = result.cancelled ? `Job #${String(result.jobNumber)} cancelled and closed.` : `Job #${String(result.jobNumber)} closed.`;
      return result.blockedJobs.length === 0
        ? done
        : `${done} ${result.blockedJobs.map((number) => `#${String(number)}`).join(", ")} still waiting for it: release them with release_job or close them as well.`;
    }
    case "close_plan":
      return result.closedJobs.length === 0
        ? `Plan of #${String(result.plan)} closed.`
        : `Plan of #${String(result.plan)} closed, with ${result.closedJobs.map((number) => `#${String(number)}`).join(", ")}.`;
    case "continue_work":
      return [`You now continue the work of #${String(result.workJobNumber)} in its thread. Latest messages there:`, ...result.context].join("\n");
    case "merge_change_set":
      return `Merge of change set #${String(result.jobNumber)} started. hello-orca reports the result in the job's thread.`;
    case "memory_write":
      return `Project memory saved (${String(result.chars)} characters).`;
    case "save_schedule":
      return `Schedule ${result.created ? "created" : "saved"} (ID ${result.scheduleId}). ${result.nextRunAt === null ? "It is switched off." : `Next run: ${result.nextRunAt}.`}`;
    case "delete_schedule":
      return `Schedule ${result.scheduleId} deleted.`;
    case "list_files":
      return result.files.length === 0
        ? "Files is empty (or contains nothing under this prefix)."
        : JSON.stringify(result.files.map((file) => ({ path: file.path, size: file.sizeBytes, type: file.mimeType, by: authorOf(file), updatedAt: file.updatedAt })), null, 2);
    case "read_file":
      return `File "${result.file.path}" staged (${describeFile(result.file)}).`;
    case "write_file":
      return `File "${result.file.path}" saved in Files (${describeFile(result.file)}).`;
    case "delete_file":
      return `File "${result.path}" deleted from Files.`;
    case "board_read":
      return JSON.stringify(
        {
          board: result.board.board.name,
          boardId: result.board.board.id,
          version: result.board.version,
          elements: result.board.elements.map((element) => ({ id: element.id, ...element.data, createdBy: boardAuthorLabel(element.createdBy), updatedBy: boardAuthorLabel(element.updatedBy) })),
          recentChanges: result.board.events.slice(0, 20).map((event) => ({ action: event.action, kind: event.kind, elementId: event.elementId, by: boardAuthorLabel(event.actor), at: event.createdAt })),
          allBoards: result.boards.map((board) => ({ name: board.name, id: board.id, elements: board.elementCount, updatedAt: board.updatedAt })),
        },
        null,
        1,
      );
    case "board_view":
      return "Board image staged.";
    case "board_create":
      return `Board "${result.board.name}" created (ID ${result.board.id}). Use board = "${result.board.name}" with board_edit and board_view. All boards: ${result.boards.map((board) => board.name).join(", ")}.`;
    case "list_pull_requests":
      return result.pullRequests.length === 0
        ? `No pull requests in "${result.repository}" with this state.`
        : JSON.stringify({ repository: result.repository, pullRequests: result.pullRequests }, null, 1);
    case "close_pull_request":
      return `Pull request #${String(result.number)} in "${result.repository}" closed.`;
    case "board_edit":
      return `Board changed (version ${String(result.result.version)}). ${result.result.elements.length > 0 ? `Elements: ${result.result.elements.map((element) => `${element.data.kind} ${element.id}`).join(", ")}.` : ""}${result.result.deleted.length > 0 ? ` Deleted: ${result.result.deleted.join(", ")}.` : ""}`;
  }
}

function authorOf(file: ProjectFile): string {
  return file.updatedBy.kind === "agent" ? `${file.updatedBy.name} (Job #${String(file.updatedBy.jobNumber)})` : file.updatedBy.name;
}

function describeFile(file: ProjectFile): string {
  return `${String(file.sizeBytes)} bytes, ${file.mimeType}, last by ${authorOf(file)}`;
}

/** The fields of a message that Claude needs; without references to internal structures. */
function compactMessage(message: ChatMessage): Record<string, unknown> {
  return {
    id: message.id,
    kind: message.kind,
    author: message.authorName,
    createdAt: message.createdAt,
    threadId: message.threadId,
    body: message.body,
    ...(message.question === null ? {} : { question: message.question.status }),
    ...(message.attachments.length === 0 ? {} : { images: message.attachments.map((attachment) => attachment.fileName) }),
    // Attached files are in Files; `read_file` with this path fetches them.
    ...(message.files.length === 0 ? {} : { files: message.files.map((file) => ({ path: file.path, type: file.mimeType, size: file.sizeBytes })) }),
  };
}
