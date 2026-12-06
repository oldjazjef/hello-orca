import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Projekt-Chat (FR-CHAT-01..04): Nachrichten, Mentions und Threads.

/** Nachrichtentypen (FR-CHAT-02): Menschen, Agents, Job-Status und Systemhinweise sind klar unterscheidbar. */
export const ChatMessageKind = z.enum(["human", "agent", "job_status", "system"]);
export type ChatMessageKind = z.infer<typeof ChatMessageKind>;

/** Worauf eine @mention zeigt: ein Mitglied, ein Team oder ein Agent des Projekts. */
export const MentionKind = z.enum(["user", "team", "agent"]);
export type MentionKind = z.infer<typeof MentionKind>;

export const Mention = z.object({ kind: MentionKind, id: z.uuid(), handle: z.string() });
export type Mention = z.infer<typeof Mention>;

export const MESSAGE_MAX_LENGTH = 10_000;
export const MESSAGE_PAGE_SIZE = 50;
export const MESSAGE_MAX_PAGE_SIZE = 100;

/**
 * Zustand einer Frage eines Agents (`ask_human`, FR-MCP-03). `pending`: wartet auf eine Antwort (Job `waiting_for_input`);
 * `answered`: beantwortet; `closed`: ohne Antwort geschlossen, weil der Job beendet oder abgebrochen wurde.
 */
export const QuestionStatus = z.enum(["pending", "answered", "closed"]);
export type QuestionStatus = z.infer<typeof QuestionStatus>;

export const ChatQuestion = z.object({
  status: QuestionStatus,
  /** Die Antwort-Nachricht, sobald beantwortet. */
  answerMessageId: z.uuid().nullable(),
});
export type ChatQuestion = z.infer<typeof ChatQuestion>;

export const ChatMessage = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  /** `null` im Hauptkanal; sonst die ID der Thread-Wurzel (die auslösende Nachricht eines Jobs). */
  threadId: z.uuid().nullable(),
  kind: ChatMessageKind,
  authorUserId: z.uuid().nullable(),
  /** Anzeigename des Menschen bzw. Name des Agents; `null` bei Status- und Systemnachrichten. */
  authorName: z.string().nullable(),
  authorAgentId: z.uuid().nullable(),
  body: z.string(),
  mentions: z.array(Mention),
  jobId: z.uuid().nullable(),
  /** Gesetzt, wenn die Nachricht eine Frage eines Agents ist (`ask_human`); sonst `null`. */
  question: ChatQuestion.nullable(),
  /** Gesetzt, wenn die Nachricht den Plan eines Koordinators zeigt (FR-KOOR-03); sonst `null`. */
  planId: z.uuid().nullable(),
  createdAt: IsoTimestamp,
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/** Body von `POST /api/workspaces/:id/projects/:projectId/messages`. Mit `threadId` landet die Nachricht im Job-Thread. */
export const PostMessageRequest = z.object({
  body: z
    .string()
    .trim()
    .min(1, { error: "Bitte eine Nachricht eingeben." })
    .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` }),
  threadId: z.uuid().nullable().default(null),
});
export type PostMessageRequest = z.output<typeof PostMessageRequest>;
export type PostMessageRequestInput = z.input<typeof PostMessageRequest>;

/** Query von `GET .../messages`; `before` ist der Cursor der vorigen Antwort (ältere Nachrichten). */
export const ListMessagesQuery = z.object({
  threadId: z.uuid().optional(),
  before: z.string().regex(/^\d{1,18}$/, { error: "Ungültiger Cursor." }).optional(),
  limit: z.coerce.number().int().min(1).max(MESSAGE_MAX_PAGE_SIZE).default(MESSAGE_PAGE_SIZE),
});
export type ListMessagesQuery = z.output<typeof ListMessagesQuery>;

/** Aufsteigend sortiert (älteste zuerst). `nextCursor` holt die davor liegenden Nachrichten; `null`, wenn es keine mehr gibt. */
export const ChatMessageListResponse = z.object({ messages: z.array(ChatMessage), nextCursor: z.string().nullable() });
export type ChatMessageListResponse = z.infer<typeof ChatMessageListResponse>;

/** Ein Vorschlag für die @mention-Vervollständigung. */
export const MentionCandidate = z.object({
  kind: MentionKind,
  handle: z.string(),
  label: z.string(),
  /** Hilfetext, z. B. das Team eines Agents oder die benötigte Capability. */
  detail: z.string().nullable(),
});
export type MentionCandidate = z.infer<typeof MentionCandidate>;

export const MentionCandidateListResponse = z.object({ candidates: z.array(MentionCandidate) });
export type MentionCandidateListResponse = z.infer<typeof MentionCandidateListResponse>;

/** `@handle` am Wortanfang (nicht in E-Mail-Adressen oder Pfaden); `(?<![\w@/.-])` schliesst Vorläufer wie `a@b` aus. */
const MENTION_PATTERN = /(?<![\w@/.-])@([a-z0-9][a-z0-9-]{0,31})/gi;

/**
 * Die in einem Nachrichtentext erwähnten Handles (ohne `@`, kleingeschrieben, ohne Doppelte, in Reihenfolge des
 * Auftretens). Server und Web verwenden dieselbe Funktion.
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
