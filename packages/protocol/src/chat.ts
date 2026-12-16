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

/** Mindest- und Höchstzahl Antwortoptionen einer Frage (wie die Entscheidungskarten in Claude Desktop). */
export const QUESTION_OPTIONS_MIN = 2;
export const QUESTION_OPTIONS_MAX = 4;
export const QUESTION_OPTION_LABEL_MAX = 80;
export const QUESTION_OPTION_DESCRIPTION_MAX = 200;

/** Eine vorgegebene Antwort auf eine Frage: kurzer Titel und ein Satz, was dann geschieht. */
export const QuestionOption = z.object({
  label: z
    .string()
    .trim()
    .min(1, { error: "Eine Option hat keinen Titel." })
    .max(QUESTION_OPTION_LABEL_MAX, { error: `Der Titel einer Option hat höchstens ${String(QUESTION_OPTION_LABEL_MAX)} Zeichen.` }),
  description: z
    .string()
    .trim()
    .max(QUESTION_OPTION_DESCRIPTION_MAX, { error: `Die Beschreibung einer Option hat höchstens ${String(QUESTION_OPTION_DESCRIPTION_MAX)} Zeichen.` })
    .default(""),
});
export type QuestionOption = z.infer<typeof QuestionOption>;

/**
 * Eine Frage eines Agents oder des Koordinators. Sie steht im Thread des Jobs und als Kopie im Hauptchat; beantwortet
 * werden kann sie an beiden Stellen, die Antwort gilt überall. Ältere Server senden nur `status` und `answerMessageId`.
 */
export const ChatQuestion = z.object({
  /** ID der Frage (für `POST …/questions/:questionId/answer`). */
  id: z.uuid().optional(),
  status: QuestionStatus,
  /** Die Antwort-Nachricht im Thread, sobald beantwortet. */
  answerMessageId: z.uuid().nullable(),
  /** Vorgegebene Antworten; leer, wenn nur frei geantwortet wird. */
  options: z.array(QuestionOption).default([]),
  /** Index der empfohlenen Option; `null` ohne Empfehlung. */
  recommended: z.number().int().min(0).nullable().default(null),
  /** Index der gewählten Option, sobald beantwortet; `null` bei einer freien Antwort. */
  choice: z.number().int().min(0).nullable().default(null),
  /** Freier Text der Antwort (zusätzlich zur Wahl oder allein); `null`, solange offen. */
  answerText: z.string().nullable().default(null),
  /** Wer geantwortet hat; `null`, solange offen. */
  answeredBy: z.string().nullable().default(null),
  /** Thread der Frage (Wurzel des Jobs); `null` bei älteren Servern. */
  threadId: z.uuid().nullable().default(null),
  /** `true` für die Kopie der Frage im Hauptchat; das Original steht im Thread. */
  mirror: z.boolean().default(false),
});
export type ChatQuestion = z.infer<typeof ChatQuestion>;

/** Body von `POST …/questions/:questionId/answer`: eine Option wählen, frei antworten oder beides. */
export const AnswerQuestionRequest = z
  .object({
    choice: z.number().int().min(0).max(QUESTION_OPTIONS_MAX - 1).nullable().default(null),
    text: z
      .string()
      .trim()
      .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` })
      .default(""),
  })
  .refine((request) => request.choice !== null || request.text !== "", { error: "Bitte eine Antwort wählen oder schreiben.", path: ["text"] });
export type AnswerQuestionRequest = z.output<typeof AnswerQuestionRequest>;
export type AnswerQuestionRequestInput = z.input<typeof AnswerQuestionRequest>;

/** Bildtypen, die der Chat anzeigt (kein SVG: darin kann Skript stecken). */
export const ImageMimeType = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export type ImageMimeType = z.infer<typeof ImageMimeType>;

/** Grösste erlaubte Bilddatei (vor der Base64-Kodierung). */
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Bestimmt den Bildtyp an den Magic Bytes, nie an der Dateiendung: So wird eine andere Datei (z. B. Zugangsdaten)
 * nicht als «Bild» gepostet. `undefined`, wenn es kein PNG, JPEG, GIF oder WebP ist.
 */
export function detectImageType(bytes: Uint8Array): ImageMimeType | undefined {
  const startsWith = (offset: number, signature: readonly number[]): boolean => signature.every((byte, index) => bytes[offset + index] === byte);
  if (startsWith(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(0, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  // «GIF87a» bzw. «GIF89a»
  if (startsWith(0, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "image/gif";
  }
  // «RIFF» <Länge> «WEBP»
  if (startsWith(0, [0x52, 0x49, 0x46, 0x46]) && startsWith(8, [0x57, 0x45, 0x42, 0x50])) {
    return "image/webp";
  }
  return undefined;
}

/** Ein Bild an einer Nachricht (z. B. ein Screenshot); die Bytes liefert `GET .../attachments/:attachmentId`. */
export const ChatAttachment = z.object({
  id: z.uuid(),
  mimeType: ImageMimeType,
  fileName: z.string(),
  sizeBytes: z.number().int().nonnegative(),
});
export type ChatAttachment = z.infer<typeof ChatAttachment>;

/** Höchstzahl angehängter Dateien je Nachricht. */
export const MESSAGE_FILES_MAX = 10;
/** Ordner der Ablage, in den Uploads aus dem Chat gehen (`chat/<JJJJ-MM-TT>/<kurz-id>-<name>`). */
export const CHAT_UPLOAD_PREFIX = "chat";
/** Grösste Länge des Dateinamens eines Chat-Uploads. */
export const CHAT_UPLOAD_NAME_MAX_LENGTH = 100;

/**
 * Eine Datei, die ein Mensch an eine Nachricht gehängt hat (Bild, PDF, Text …). Die Bytes liegen in der Ablage des
 * Projekts (`GET …/files/:fileId/content`); Agents holen sie über `read_file` mit `path`. `fileId` ist `null`, wenn die
 * Datei inzwischen aus der Ablage gelöscht wurde; Name und Pfad bleiben zur Anzeige erhalten.
 */
export const ChatFile = z.object({
  fileId: z.uuid().nullable(),
  path: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
});
export type ChatFile = z.infer<typeof ChatFile>;

/** Query von `PUT …/chat-uploads`: Name der Datei; den Pfad in der Ablage vergibt der Server. */
export const ChatUploadQuery = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: "Der Dateiname fehlt." })
    .max(255, { error: "Der Dateiname ist zu lang." }),
});
export type ChatUploadQuery = z.infer<typeof ChatUploadQuery>;

/**
 * Macht aus einem beliebigen Dateinamen einen gültigen Pfadteil der Ablage: ohne Steuerzeichen und Schrägstriche,
 * ohne führende Punkte, gekürzt mit erhaltener Endung. Leer wird zu «datei».
 */
export function safeUploadName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let cleaned = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  if (cleaned === "") {
    cleaned = "datei";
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
  /** `null` im Hauptkanal; sonst die ID der Thread-Wurzel (die auslösende Nachricht eines Jobs). */
  threadId: z.uuid().nullable(),
  /** Eigener Chat der Nachricht; `null` = Hauptchat. Ältere Server senden das Feld nicht. */
  chatId: z.uuid().nullable().default(null),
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
  /** Bilder der Nachricht (von Agents über `post_image`); meist leer. */
  attachments: z.array(ChatAttachment),
  /** Dateien, die ein Mensch angehängt hat (in der Ablage); meist leer. Ältere Server senden das Feld nicht. */
  files: z.array(ChatFile).default([]),
  createdAt: IsoTimestamp,
});
export type ChatMessage = z.infer<typeof ChatMessage>;

/** Höchstzahl der Board-Elemente, die eine Nachricht als Kontext mitnimmt. */
export const MESSAGE_BOARD_ELEMENTS_MAX = 50;

/**
 * Body von `POST /api/workspaces/:id/projects/:projectId/messages`. Mit `threadId` landet die Nachricht im Job-Thread.
 * `fileIds` sind Dateien der Ablage (meist zuvor über `PUT …/chat-uploads` hochgeladen); mit Dateien darf der Text leer sein.
 */
export const PostMessageRequest = z
  .object({
    body: z
      .string()
      .trim()
      .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` })
      .default(""),
    threadId: z.uuid().nullable().default(null),
    /** Eigener Chat für eine Nachricht im Hauptkanal; `null` = Hauptchat. Im Thread gilt der Chat der Wurzel. */
    chatId: z.uuid().nullable().default(null),
    fileIds: z
      .array(z.uuid())
      .max(MESSAGE_FILES_MAX, { error: `Höchstens ${String(MESSAGE_FILES_MAX)} Dateien je Nachricht.` })
      .default([]),
    /** Elemente des Boards, die als Kontext mitgehen (Auftrag vom Board aus); meist leer. */
    boardElementIds: z
      .array(z.uuid())
      .max(MESSAGE_BOARD_ELEMENTS_MAX, { error: `Höchstens ${String(MESSAGE_BOARD_ELEMENTS_MAX)} Elemente des Boards je Nachricht.` })
      .default([]),
  })
  .superRefine((request, ctx) => {
    if (request.body === "" && request.fileIds.length === 0) {
      ctx.addIssue({ code: "custom", path: ["body"], message: "Bitte eine Nachricht eingeben." });
    }
    if (new Set(request.fileIds).size !== request.fileIds.length) {
      ctx.addIssue({ code: "custom", path: ["fileIds"], message: "Eine Datei ist doppelt angehängt." });
    }
    if (new Set(request.boardElementIds).size !== request.boardElementIds.length) {
      ctx.addIssue({ code: "custom", path: ["boardElementIds"], message: "Ein Element des Boards ist doppelt angegeben." });
    }
  });
export type PostMessageRequest = z.output<typeof PostMessageRequest>;
export type PostMessageRequestInput = z.input<typeof PostMessageRequest>;

/** Query von `GET .../messages`; `before` ist der Cursor der vorigen Antwort (ältere Nachrichten). */
export const ListMessagesQuery = z.object({
  threadId: z.uuid().optional(),
  /** Eigener Chat (ohne `threadId`); fehlt er, ist der Hauptchat gemeint. Ein Fork liefert auch den übernommenen Verlauf. */
  chatId: z.uuid().optional(),
  before: z.string().regex(/^\d{1,18}$/, { error: "Ungültiger Cursor." }).optional(),
  limit: z.coerce.number().int().min(1).max(MESSAGE_MAX_PAGE_SIZE).default(MESSAGE_PAGE_SIZE),
});
export type ListMessagesQuery = z.output<typeof ListMessagesQuery>;

/** Aufsteigend sortiert (älteste zuerst). `nextCursor` holt die davor liegenden Nachrichten; `null`, wenn es keine mehr gibt. */
export const ChatMessageListResponse = z.object({ messages: z.array(ChatMessage), nextCursor: z.string().nullable() });
export type ChatMessageListResponse = z.infer<typeof ChatMessageListResponse>;

/** Ein Bild aus einem Job-Thread, für die Vorschau an der Job-Karte im Hauptkanal. */
export const ThreadImage = z.object({
  /** Die Thread-Wurzel (die auslösende Nachricht des Jobs). */
  threadId: z.uuid(),
  messageId: z.uuid(),
  attachment: ChatAttachment,
});
export type ThreadImage = z.infer<typeof ThreadImage>;

/** Höchstens so viele Bilder liefert `GET .../thread-images` (die neuesten). */
export const THREAD_IMAGES_LIMIT = 200;

/** Antwort von `GET .../thread-images`: Bilder aus Job-Threads, aufsteigend nach Zeit. */
export const ThreadImageListResponse = z.object({ images: z.array(ThreadImage) });
export type ThreadImageListResponse = z.infer<typeof ThreadImageListResponse>;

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

// ---------------------------------------------------------------- Eigene Chats

/** Höchstlänge des Titels eines eigenen Chats. */
export const CHAT_TITLE_MAX_LENGTH = 80;

const ChatTitle = z
  .string()
  .trim()
  .min(1, { error: "Bitte einen Titel eingeben." })
  .max(CHAT_TITLE_MAX_LENGTH, { error: `Höchstens ${String(CHAT_TITLE_MAX_LENGTH)} Zeichen erlaubt.` });

/**
 * Ein eigener Chat neben dem Hauptchat, mit eigenem Verlauf für den Koordinator. Ein Fork übernimmt den Verlauf seines
 * Ursprungs bis zu einer Nachricht; die übernommenen Nachrichten tragen die `chatId` ihres Ursprungs.
 */
export const ProjectChat = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  createdByUserId: z.uuid().nullable(),
  /** Gesetzt bei einem Fork: Ursprung (`null` = Hauptchat) und die letzte übernommene Nachricht. */
  forkedFrom: z.object({ chatId: z.uuid().nullable(), messageId: z.uuid().nullable() }).nullable(),
  archived: z.boolean(),
  createdAt: IsoTimestamp,
  lastMessageAt: IsoTimestamp,
});
export type ProjectChat = z.infer<typeof ProjectChat>;

/** Antwort von `GET .../chats`: die eigenen Chats, zuletzt aktive zuerst (archivierte nur auf Wunsch). */
export const ProjectChatListResponse = z.object({ chats: z.array(ProjectChat) });
export type ProjectChatListResponse = z.infer<typeof ProjectChatListResponse>;

export const ListChatsQuery = z.object({ archived: z.enum(["true", "false"]).default("false").transform((value) => value === "true") });
export type ListChatsQuery = z.output<typeof ListChatsQuery>;

/**
 * Body von `POST .../chats`. Ohne `forkFrom` ein neuer, leerer Chat. Mit `forkFrom` ein Fork: Er übernimmt den Verlauf
 * des Chats `chatId` (`null` = Hauptchat) bis einschliesslich `messageId`. Ohne Titel vergibt der Server einen.
 */
export const CreateChatRequest = z.object({
  title: ChatTitle.optional(),
  forkFrom: z.object({ chatId: z.uuid().nullable(), messageId: z.uuid() }).optional(),
});
export type CreateChatRequest = z.output<typeof CreateChatRequest>;
export type CreateChatRequestInput = z.input<typeof CreateChatRequest>;

/** Body von `PATCH .../chats/:chatId`: umbenennen und/oder (de)archivieren. */
export const UpdateChatRequest = z
  .object({ title: ChatTitle.optional(), archived: z.boolean().optional() })
  .refine((request) => request.title !== undefined || request.archived !== undefined, { error: "Nichts zu ändern." });
export type UpdateChatRequest = z.output<typeof UpdateChatRequest>;

/** Was in einem Chat gerade los ist: dort wird gearbeitet, oder ein Mensch ist gefragt (Frage, Plan-Freigabe, Anmeldung). */
export const ChatActivityState = z.enum(["working", "attention"]);
export type ChatActivityState = z.infer<typeof ChatActivityState>;

export const ChatActivity = z.object({
  projectId: z.uuid(),
  /** `null` = Hauptchat. */
  chatId: z.uuid().nullable(),
  state: ChatActivityState,
});
export type ChatActivity = z.infer<typeof ChatActivity>;

/** Antwort von `GET /api/workspaces/:id/chat-activity`: nur Chats, in denen etwas los ist. */
export const ChatActivityResponse = z.object({ activity: z.array(ChatActivity) });
export type ChatActivityResponse = z.infer<typeof ChatActivityResponse>;
