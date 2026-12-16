import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Project chat (FR-CHAT-01..04): messages, mentions and threads.

/** Message types (FR-CHAT-02): humans, agents, job status and system notices are clearly distinguishable. */
export const ChatMessageKind = z.enum(["human", "agent", "job_status", "system"]);
export type ChatMessageKind = z.infer<typeof ChatMessageKind>;

/** What an @mention points to: a member, a team or an agent of the project. */
export const MentionKind = z.enum(["user", "team", "agent"]);
export type MentionKind = z.infer<typeof MentionKind>;

export const Mention = z.object({ kind: MentionKind, id: z.uuid(), handle: z.string() });
export type Mention = z.infer<typeof Mention>;

export const MESSAGE_MAX_LENGTH = 10_000;
export const MESSAGE_PAGE_SIZE = 50;
export const MESSAGE_MAX_PAGE_SIZE = 100;

/**
 * State of an agent's question (`ask_human`, FR-MCP-03). `pending`: waiting for an answer (job `waiting_for_input`);
 * `answered`: answered; `closed`: closed without an answer because the job ended or was cancelled.
 */
export const QuestionStatus = z.enum(["pending", "answered", "closed"]);
export type QuestionStatus = z.infer<typeof QuestionStatus>;

export const ChatQuestion = z.object({
  status: QuestionStatus,
  /** The answer message, once answered. */
  answerMessageId: z.uuid().nullable(),
});
export type ChatQuestion = z.infer<typeof ChatQuestion>;

/** Image types the chat displays (no SVG: it can contain script). */
export const ImageMimeType = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export type ImageMimeType = z.infer<typeof ImageMimeType>;

/** Largest allowed image file (before Base64 encoding). */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Determines the image type from the magic bytes, never from the file extension: this way another file (e.g. credentials)
 * is not posted as an "image". `undefined` if it is not a PNG, JPEG, GIF or WebP.
 */
export function detectImageType(bytes: Uint8Array): ImageMimeType | undefined {
  const startsWith = (offset: number, signature: readonly number[]): boolean => signature.every((byte, index) => bytes[offset + index] === byte);
  if (startsWith(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(0, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  // "GIF87a" or "GIF89a"
  if (startsWith(0, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "image/gif";
  }
  // "RIFF" <length> "WEBP"
  if (startsWith(0, [0x52, 0x49, 0x46, 0x46]) && startsWith(8, [0x57, 0x45, 0x42, 0x50])) {
    return "image/webp";
  }
  return undefined;
}

/** An image on a message (e.g. a screenshot); the bytes come from `GET .../attachments/:attachmentId`. */
export const ChatAttachment = z.object({
  id: z.uuid(),
  mimeType: ImageMimeType,
  fileName: z.string(),
  sizeBytes: z.number().int().nonnegative(),
});
export type ChatAttachment = z.infer<typeof ChatAttachment>;

/** Maximum number of attached files per message. */
export const MESSAGE_FILES_MAX = 10;
/** Folder in Files where uploads from the chat go (`chat/<YYYY-MM-DD>/<short-id>-<name>`). */
export const CHAT_UPLOAD_PREFIX = "chat";
/** Longest length of the file name of a chat upload. */
export const CHAT_UPLOAD_NAME_MAX_LENGTH = 100;

/**
 * A file a human attached to a message (image, PDF, text …). The bytes are in the project's Files
 * (`GET …/files/:fileId/content`); agents fetch them via `read_file` with `path`. `fileId` is `null` if the
 * file has since been deleted from Files; name and path are kept for display.
 */
export const ChatFile = z.object({
  fileId: z.uuid().nullable(),
  path: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
});
export type ChatFile = z.infer<typeof ChatFile>;

/** Query of `PUT …/chat-uploads`: name of the file; the server assigns the path in Files. */
export const ChatUploadQuery = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "The file name is missing." })
    .max(255, { error: "The file name is too long." }),
});
export type ChatUploadQuery = z.infer<typeof ChatUploadQuery>;

/**
 * Turns any file name into a valid path segment of Files: without control characters and slashes,
 * without leading dots, shortened while keeping the extension. Empty becomes "file".
 */
export function safeUploadName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let cleaned = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  if (cleaned === "") {
    cleaned = "file";
  }
  if (cleaned.length <= CHAT_UPLOAD_NAME_MAX_LENGTH) {
    return cleaned;
  }
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && cleaned.length - dot <= 10 ? cleaned.slice(dot) : "";
  return `${cleaned.slice(0, CHAT_UPLOAD_NAME_MAX_LENGTH - extension.length).trimEnd()}${extension}`;
}

export const ChatMessage = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  /** `null` in the main channel; otherwise the ID of the thread root (the message that triggered a job). */
  threadId: z.uuid().nullable(),
  kind: ChatMessageKind,
  authorUserId: z.uuid().nullable(),
  /** Display name of the human or name of the agent; `null` for status and system messages. */
  authorName: z.string().nullable(),
  authorAgentId: z.uuid().nullable(),
  body: z.string(),
  mentions: z.array(Mention),
  jobId: z.uuid().nullable(),
  /** Set if the message is an agent's question (`ask_human`); otherwise `null`. */
  question: ChatQuestion.nullable(),
  /** Set if the message shows a coordinator's plan (FR-KOOR-03); otherwise `null`. */
  planId: z.uuid().nullable(),
  /** Images of the message (from agents via `post_image`); usually empty. */
  attachments: z.array(ChatAttachment),
  /** Files a human attached (in Files); usually empty. Older servers do not send the field. */
  files: z.array(ChatFile).default([]),
  createdAt: IsoTimestamp,
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/** Maximum number of board elements a message takes along as context. */
export const MESSAGE_BOARD_ELEMENTS_MAX = 50;

/**
 * Body of `POST /api/workspaces/:id/projects/:projectId/messages`. With `threadId` the message lands in the job thread.
 * `fileIds` are files in Files (usually uploaded beforehand via `PUT …/chat-uploads`); with files the text may be empty.
 */
export const PostMessageRequest = z
  .object({
    body: z
      .string()
      .trim()
      .max(MESSAGE_MAX_LENGTH, { error: `At most ${String(MESSAGE_MAX_LENGTH)} characters allowed.` })
      .default(""),
    threadId: z.uuid().nullable().default(null),
    fileIds: z
      .array(z.uuid())
      .max(MESSAGE_FILES_MAX, { error: `At most ${String(MESSAGE_FILES_MAX)} files per message.` })
      .default([]),
    /** Elements of the board that go along as context (task from the board); usually empty. */
    boardElementIds: z
      .array(z.uuid())
      .max(MESSAGE_BOARD_ELEMENTS_MAX, { error: `At most ${String(MESSAGE_BOARD_ELEMENTS_MAX)} board elements per message.` })
      .default([]),
  })
  .superRefine((request, ctx) => {
    if (request.body === "" && request.fileIds.length === 0) {
      ctx.addIssue({ code: "custom", path: ["body"], message: "Please enter a message." });
    }
    if (new Set(request.fileIds).size !== request.fileIds.length) {
      ctx.addIssue({ code: "custom", path: ["fileIds"], message: "A file is attached twice." });
    }
    if (new Set(request.boardElementIds).size !== request.boardElementIds.length) {
      ctx.addIssue({ code: "custom", path: ["boardElementIds"], message: "A board element is specified twice." });
    }
  });
export type PostMessageRequest = z.output<typeof PostMessageRequest>;
export type PostMessageRequestInput = z.input<typeof PostMessageRequest>;

/** Query of `GET .../messages`; `before` is the cursor of the previous response (older messages). */
export const ListMessagesQuery = z.object({
  threadId: z.uuid().optional(),
  before: z.string().regex(/^\d{1,18}$/, { error: "Invalid cursor." }).optional(),
  limit: z.coerce.number().int().min(1).max(MESSAGE_MAX_PAGE_SIZE).default(MESSAGE_PAGE_SIZE),
});
export type ListMessagesQuery = z.output<typeof ListMessagesQuery>;

/** Sorted ascending (oldest first). `nextCursor` fetches the messages before; `null` if there are no more. */
export const ChatMessageListResponse = z.object({ messages: z.array(ChatMessage), nextCursor: z.string().nullable() });
export type ChatMessageListResponse = z.infer<typeof ChatMessageListResponse>;

/** An image from a job thread, for the preview on the job card in the main channel. */
export const ThreadImage = z.object({
  /** The thread root (the message that triggered the job). */
  threadId: z.uuid(),
  messageId: z.uuid(),
  attachment: ChatAttachment,
});
export type ThreadImage = z.infer<typeof ThreadImage>;

/** At most this many images are returned by `GET .../thread-images` (the newest). */
export const THREAD_IMAGES_LIMIT = 200;

/** Response of `GET .../thread-images`: images from job threads, ascending by time. */
export const ThreadImageListResponse = z.object({ images: z.array(ThreadImage) });
export type ThreadImageListResponse = z.infer<typeof ThreadImageListResponse>;

/** A suggestion for @mention completion. */
export const MentionCandidate = z.object({
  kind: MentionKind,
  handle: z.string(),
  label: z.string(),
  /** Help text, e.g. an agent's team or the required capability. */
  detail: z.string().nullable(),
});
export type MentionCandidate = z.infer<typeof MentionCandidate>;

export const MentionCandidateListResponse = z.object({ candidates: z.array(MentionCandidate) });
export type MentionCandidateListResponse = z.infer<typeof MentionCandidateListResponse>;

/** `@handle` at the start of a word (not in email addresses or paths); `(?<![\w@/.-])` excludes predecessors like `a@b`. */
const MENTION_PATTERN = /(?<![\w@/.-])@([a-z0-9][a-z0-9-]{0,31})/gi;

/**
 * The handles mentioned in a message text (without `@`, lowercase, without duplicates, in order of
 * appearance). Server and web use the same function.
 */
export function extractMentionHandles(body: string): string[] {
  const handles: string[] = [];
  for (const match of body.matchAll(MENTION_PATTERN)) {
    const handle = (match[1] ?? "").toLowerCase().replace(/-+$/, "");
    if (handle !== "" && !handles.includes(handle)) {
      handles.push(handle);
    }
  }
  return handles;
}
