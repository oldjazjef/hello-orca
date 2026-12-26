import { z } from "zod";
import { ChatMessage, IMAGE_MAX_BYTES, ImageMimeType, MESSAGE_MAX_LENGTH, QUESTION_OPTIONS_MAX, QUESTION_OPTIONS_MIN, QuestionOption } from "./chat.js";
import { BoardCreateResult, BoardEditResult, BoardReadResult, BoardToolCall, BoardViewResult } from "./board-tools.js";
import { DeleteFileResult, FileToolCall, ListFilesResult, ReadFileResult, WriteFileResult } from "./files.js";
import { ClosePullRequestResult, ListPullRequestsResult, PullRequestToolCall } from "./pull-request-tools.js";
import { ClosePlanInput, ClosePlanResult, ContinueWorkInput, ReportBlockedInput, ContinueWorkResult, ReportBlockedResult, CloseJobInput, CloseJobResult, MergeChangeSetInput, MergeChangeSetResult, ProposePlanInput, ProposePlanResult, ReleaseJobInput, ReleaseJobResult, RequestJobInput, RequestJobResult, RetryJobInput, RetryJobResult } from "./plan-tools.js";
import { MemoryWriteInput, MemoryWriteResult } from "./harness.js";
import { KnowledgeDocumentReadInput, KnowledgeDocumentReadResult, KnowledgeDocumentsInput, KnowledgeDocumentsResult, KnowledgeFlagInput, KnowledgeFlagResult } from "./knowledge-connector-wire.js";
import { KnowledgeGetInput, KnowledgeGetResult, KnowledgeInsightsInput, KnowledgeInsightsResult, KnowledgeLinkInput, KnowledgeLinkResult, KnowledgeProposeInput, KnowledgeProposeResult, KnowledgeRelatedInput, KnowledgeRelatedResult, KnowledgeRulesInput, KnowledgeRulesResult, KnowledgeSearchInput, KnowledgeSearchResult } from "./knowledge.js";
import { HANDLE_PATTERN } from "./workspaces.js";
import { RequestReviewInput, RequestReviewResult } from "./review.js";
import { DeleteScheduleInput, DeleteScheduleResult, SaveScheduleInput, SaveScheduleResult } from "./schedules.js";

// Runner MCP (FR-MCP-01..05): the hello-orca tools that Claude calls in the runner. The MCP server in the container talks
// to the host over a Unix socket (`AgentSocketRequest`/`AgentSocketResponse`); the host forwards the calls to the server as
// `agentRequest` and returns its `agentResponse`. The host assigns each request to the job whose socket it came from: the
// container can never speak for another job.

/**
 * Tools provided by the runner MCP server. The `knowledge_*` tools are for every agent including the coordinator. `propose_plan`, `retry_job`, `release_job`, `close_job`, `close_plan`, `merge_change_set`, `memory_write`, `save_schedule`, `delete_schedule` and `continue_work` are reserved for the coordinator (FR-KOOR-03); other
 * agents get an error for them. The Files tools are in `files.ts` (`FileToolName`).
 */
export const AgentToolName = z.enum(["post_message", "post_image", "ask_human", "read_messages", "request_job", "propose_plan", "retry_job", "release_job", "close_job", "close_plan", "merge_change_set", "memory_write", "request_review", "save_schedule", "delete_schedule", "continue_work", "report_blocked", "knowledge_search", "knowledge_get", "knowledge_related", "knowledge_rules", "knowledge_propose", "knowledge_link", "knowledge_documents", "knowledge_document_read", "knowledge_flag", "knowledge_insights"]);
export type AgentToolName = z.infer<typeof AgentToolName>;

/** Tools the server executes in `CoordinatorToolsService` (reserved for the coordinator, except `request_job`). */
export const COORDINATOR_TOOL_NAMES = ["request_job", "propose_plan", "retry_job", "release_job", "close_job", "close_plan", "merge_change_set", "memory_write", "save_schedule", "delete_schedule", "continue_work"] as const satisfies readonly AgentToolName[];
export type CoordinatorToolName = (typeof COORDINATOR_TOOL_NAMES)[number];

export function isCoordinatorToolName(tool: AgentToolName): tool is CoordinatorToolName {
  return COORDINATOR_TOOL_NAMES.some((name) => name === tool);
}

/** Maximum number of messages per `read_messages` call. */
export const AGENT_READ_MAX_LIMIT = 100;
/** Default for `read_messages` when no limit is given. */
export const AGENT_READ_DEFAULT_LIMIT = 20;

/** Input of `post_message`: a message in the job's thread (FR-MCP-02). */
export const PostMessageInput = z.object({
  text: z
    .string()
    .trim()
    .min(1, { error: "The text is empty." })
    .max(MESSAGE_MAX_LENGTH, { error: `At most ${String(MESSAGE_MAX_LENGTH)} characters allowed.` }),
});
export type PostMessageInput = z.infer<typeof PostMessageInput>;

/** Length of the Base64 text needed at most for `IMAGE_MAX_BYTES` raw bytes. */
const IMAGE_BASE64_MAX_LENGTH = Math.ceil(IMAGE_MAX_BYTES / 3) * 4;

/**
 * Input of `post_image` between MCP server and host/server: the image as Base64 (FR-MCP-02). The MCP server determines the
 * type from the magic bytes; the server checks it again.
 */
export const PostImageInput = z.object({
  data: z
    .string()
    .min(1, { error: "The image is empty." })
    .max(IMAGE_BASE64_MAX_LENGTH, { error: `The image is larger than ${String(IMAGE_MAX_BYTES / 1024 / 1024)} MB.` })
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, { error: "The image is not validly encoded." }),
  mimeType: ImageMimeType,
  fileName: z.string().min(1).max(200),
  caption: z
    .string()
    .trim()
    .max(MESSAGE_MAX_LENGTH, { error: `At most ${String(MESSAGE_MAX_LENGTH)} characters allowed.` })
    .optional(),
});
export type PostImageInput = z.infer<typeof PostImageInput>;

/** Input of the MCP tool `post_image` as Claude sees it: a file path instead of the bytes. */
export const PostImageToolInput = z.object({
  path: z.string().min(1, { error: "The path is empty." }).max(4096),
  caption: PostImageInput.shape.caption,
});
export type PostImageToolInput = z.infer<typeof PostImageToolInput>;

/** Fields of `ask_human` without the check across several fields (for the MCP tool's input schema). */
export const AskHumanFields = z.object({
  question: z
    .string()
    .trim()
    .min(1, { error: "The question is empty." })
    .max(MESSAGE_MAX_LENGTH, { error: `At most ${String(MESSAGE_MAX_LENGTH)} characters allowed.` }),
  mention: z.string().regex(HANDLE_PATTERN, { error: "Invalid handle." }).optional(),
  /** 2 to 4 predefined answers (title and one sentence on what happens then); without them only a free answer. */
  options: z
    .array(QuestionOption)
    .min(QUESTION_OPTIONS_MIN, { error: `At least ${String(QUESTION_OPTIONS_MIN)} options or none at all.` })
    .max(QUESTION_OPTIONS_MAX, { error: `At most ${String(QUESTION_OPTIONS_MAX)} options.` })
    .optional(),
  /** Index of the recommended option (from 0). */
  recommended: z.number().int().min(0).max(QUESTION_OPTIONS_MAX - 1).optional(),
});

/**
 * Input of `ask_human`: a question to a human, optionally with @mention and answer options (FR-MCP-03). The
 * question appears in the job's thread and in the main chat; humans choose an option or answer freely.
 */
export const AskHumanInput = AskHumanFields.superRefine((input, ctx) => {
  if (input.recommended === undefined) {
    return;
  }
  if (input.options === undefined) {
    ctx.addIssue({ code: "custom", path: ["recommended"], message: "A recommendation needs options." });
  } else if (input.recommended >= input.options.length) {
    ctx.addIssue({ code: "custom", path: ["recommended"], message: `recommended points to no option (0 to ${String(input.options.length - 1)}).` });
  }
});
export type AskHumanInput = z.output<typeof AskHumanInput>;

/** Input of `read_messages`: further chat history of the project, filtered (FR-MCP-05). */
export const ReadMessagesInput = z.object({
  scope: z.enum(["thread", "main"]),
  limit: z.number().int().min(1).max(AGENT_READ_MAX_LIMIT).default(AGENT_READ_DEFAULT_LIMIT),
  /** Cursor of the previous response (older messages). */
  before: z.string().regex(/^\d{1,18}$/, { error: "Invalid cursor." }).optional(),
  /** Only messages that mention the agent of this job. */
  mentionsMe: z.boolean().default(false),
});
export type ReadMessagesInput = z.infer<typeof ReadMessagesInput>;

/** A tool call with its input; the input is typed per tool. */
export const AgentToolCall = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("post_message"), input: PostMessageInput }),
  z.object({ tool: z.literal("post_image"), input: PostImageInput }),
  z.object({ tool: z.literal("ask_human"), input: AskHumanInput }),
  z.object({ tool: z.literal("read_messages"), input: ReadMessagesInput }),
  z.object({ tool: z.literal("request_job"), input: RequestJobInput }),
  z.object({ tool: z.literal("propose_plan"), input: ProposePlanInput }),
  z.object({ tool: z.literal("retry_job"), input: RetryJobInput }),
  z.object({ tool: z.literal("release_job"), input: ReleaseJobInput }),
  z.object({ tool: z.literal("close_job"), input: CloseJobInput }),
  z.object({ tool: z.literal("close_plan"), input: ClosePlanInput }),
  z.object({ tool: z.literal("merge_change_set"), input: MergeChangeSetInput }),
  z.object({ tool: z.literal("memory_write"), input: MemoryWriteInput }),
  z.object({ tool: z.literal("request_review"), input: RequestReviewInput }),
  z.object({ tool: z.literal("save_schedule"), input: SaveScheduleInput }),
  z.object({ tool: z.literal("delete_schedule"), input: DeleteScheduleInput }),
  z.object({ tool: z.literal("continue_work"), input: ContinueWorkInput }),
  z.object({ tool: z.literal("report_blocked"), input: ReportBlockedInput }),
  z.object({ tool: z.literal("knowledge_search"), input: KnowledgeSearchInput }),
  z.object({ tool: z.literal("knowledge_get"), input: KnowledgeGetInput }),
  z.object({ tool: z.literal("knowledge_related"), input: KnowledgeRelatedInput }),
  z.object({ tool: z.literal("knowledge_rules"), input: KnowledgeRulesInput }),
  z.object({ tool: z.literal("knowledge_propose"), input: KnowledgeProposeInput }),
  z.object({ tool: z.literal("knowledge_link"), input: KnowledgeLinkInput }),
  z.object({ tool: z.literal("knowledge_documents"), input: KnowledgeDocumentsInput }),
  z.object({ tool: z.literal("knowledge_document_read"), input: KnowledgeDocumentReadInput }),
  z.object({ tool: z.literal("knowledge_flag"), input: KnowledgeFlagInput }),
  z.object({ tool: z.literal("knowledge_insights"), input: KnowledgeInsightsInput }),
]);
export type AgentToolCall = z.infer<typeof AgentToolCall>;

/** Whether the call goes to the coordinator tools (narrows the call, not just the name). */
export function isCoordinatorCall(call: AgentToolCall): call is Extract<AgentToolCall, { tool: CoordinatorToolName }> {
  return isCoordinatorToolName(call.tool);
}

/** Result of `post_message`: the stored message. */
export const PostMessageResult = z.object({ tool: z.literal("post_message"), messageId: z.uuid() });
export type PostMessageResult = z.infer<typeof PostMessageResult>;

/** Result of `post_image`: the stored message with its image. */
export const PostImageResult = z.object({ tool: z.literal("post_image"), messageId: z.uuid(), attachmentId: z.uuid() });
export type PostImageResult = z.infer<typeof PostImageResult>;

/** Result of `ask_human`: a human's answer from the thread (FR-MCP-03). */
export const AskHumanResult = z.object({
  tool: z.literal("ask_human"),
  /** The answer message in the thread. */
  messageId: z.uuid(),
  answer: z.string().max(MESSAGE_MAX_LENGTH + 1000),
  /** Display name of the answering human. */
  author: z.string().nullable(),
  /** Index of the chosen option; `null` for a free answer. Older servers do not send the field. */
  choice: z.number().int().min(0).nullable().optional(),
});
export type AskHumanResult = z.infer<typeof AskHumanResult>;

/** Result of `read_messages`; `nextCursor` fetches older messages (like `GET …/messages`). */
export const ReadMessagesResult = z.object({
  tool: z.literal("read_messages"),
  messages: z.array(ChatMessage).max(AGENT_READ_MAX_LIMIT),
  nextCursor: z.string().nullable(),
});
export type ReadMessagesResult = z.infer<typeof ReadMessagesResult>;

export const AgentToolResult = z.discriminatedUnion("tool", [PostMessageResult, PostImageResult, AskHumanResult, ReadMessagesResult, RequestJobResult, ProposePlanResult, RetryJobResult, ReleaseJobResult, CloseJobResult, ClosePlanResult, MergeChangeSetResult, MemoryWriteResult, RequestReviewResult, SaveScheduleResult, DeleteScheduleResult, ContinueWorkResult, ReportBlockedResult, KnowledgeSearchResult, KnowledgeGetResult, KnowledgeRelatedResult, KnowledgeRulesResult, KnowledgeProposeResult, KnowledgeLinkResult, KnowledgeDocumentsResult, KnowledgeDocumentReadResult, KnowledgeFlagResult, KnowledgeInsightsResult]);
export type AgentToolResult = z.infer<typeof AgentToolResult>;

/** Response to a tool call: success with a result or an error with a message for Claude. */
export const AgentOutcome = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: AgentToolResult }),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(2000) }),
]);
export type AgentOutcome = z.infer<typeof AgentOutcome>;

/**
 * A call over the job socket: the server's tools (`AgentToolCall`) and the Files tools (`FileToolCall`) that the
 * host itself executes over HTTP.
 */
export const AgentSocketCall = z.discriminatedUnion("tool", [...AgentToolCall.options, ...FileToolCall.options, ...BoardToolCall.options, ...PullRequestToolCall.options]);
export type AgentSocketCall = z.infer<typeof AgentSocketCall>;

export const AgentSocketResult = z.discriminatedUnion("tool", [...AgentToolResult.options, ListFilesResult, ReadFileResult, WriteFileResult, DeleteFileResult, BoardReadResult, BoardViewResult, BoardEditResult, BoardCreateResult, ListPullRequestsResult, ClosePullRequestResult]);
export type AgentSocketResult = z.infer<typeof AgentSocketResult>;

/** Response over the job socket; a server `AgentOutcome` is always also a valid `AgentSocketOutcome`. */
export const AgentSocketOutcome = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: AgentSocketResult }),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(2000) }),
]);
export type AgentSocketOutcome = z.infer<typeof AgentSocketOutcome>;

/** Request over the Unix socket (MCP server → host), one JSON line. */
export const AgentSocketRequest = z.object({ requestId: z.uuid(), call: AgentSocketCall });
export type AgentSocketRequest = z.infer<typeof AgentSocketRequest>;

/** Response over the Unix socket (host → MCP server), one JSON line. */
export const AgentSocketResponse = z.object({ requestId: z.uuid(), outcome: AgentSocketOutcome });
export type AgentSocketResponse = z.infer<typeof AgentSocketResponse>;

/**
 * Tool call of a job (host → server). `requestId` is generated by the MCP server; the server deduplicates by
 * (jobId, requestId) so that a retry after a reconnect does not create a second message.
 */
export const AgentRequestMessage = z.object({
  type: z.literal("agentRequest"),
  jobId: z.uuid(),
  requestId: z.uuid(),
  call: AgentToolCall,
});
export type AgentRequestMessage = z.infer<typeof AgentRequestMessage>;

/** Result of a tool call (server → host). For `ask_human` it only arrives once a human has answered. */
export const AgentResponseMessage = z.object({
  type: z.literal("agentResponse"),
  jobId: z.uuid(),
  requestId: z.uuid(),
  outcome: AgentOutcome,
});
export type AgentResponseMessage = z.infer<typeof AgentResponseMessage>;
