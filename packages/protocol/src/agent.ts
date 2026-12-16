import { z } from "zod";
import { ChatMessage, IMAGE_MAX_BYTES, ImageMimeType, MESSAGE_MAX_LENGTH, QUESTION_OPTIONS_MAX, QUESTION_OPTIONS_MIN, QuestionOption } from "./chat.js";
import { BoardEditResult, BoardReadResult, BoardToolCall, BoardViewResult } from "./board-tools.js";
import { FileToolCall, ListFilesResult, ReadFileResult, WriteFileResult } from "./files.js";
import { ClosePlanInput, ClosePlanResult, CloseJobInput, CloseJobResult, MergeChangeSetInput, MergeChangeSetResult, ProposePlanInput, ProposePlanResult, ReleaseJobInput, ReleaseJobResult, RequestJobInput, RequestJobResult, RetryJobInput, RetryJobResult } from "./plan-tools.js";
import { MemoryWriteInput, MemoryWriteResult } from "./harness.js";
import { HANDLE_PATTERN } from "./workspaces.js";

// Runner-MCP (FR-MCP-01..05): Die hello-orca-Werkzeuge, die Claude im Runner aufruft. Der MCP-Server im Container spricht
// über einen Unix-Socket mit dem Host (`AgentSocketRequest`/`AgentSocketResponse`); der Host leitet die Aufrufe als
// `agentRequest` an den Server weiter und liefert dessen `agentResponse` zurück. Der Host ordnet jede Anfrage dem Job zu,
// dessen Socket sie kam: Der Container kann nie für einen anderen Job sprechen.

/**
 * Werkzeuge, die der Runner-MCP-Server bereitstellt. `propose_plan`, `retry_job`, `release_job`, `close_job`, `close_plan`, `merge_change_set` und `memory_write` sind dem Koordinator vorbehalten (FR-KOOR-03); andere
 * Agents bekommen dafür einen Fehler. Die Werkzeuge der Ablage stehen in `files.ts` (`FileToolName`).
 */
export const AgentToolName = z.enum(["post_message", "post_image", "ask_human", "read_messages", "request_job", "propose_plan", "retry_job", "release_job", "close_job", "close_plan", "merge_change_set", "memory_write"]);
export type AgentToolName = z.infer<typeof AgentToolName>;

/** Höchstzahl Nachrichten je `read_messages`-Aufruf. */
export const AGENT_READ_MAX_LIMIT = 100;
/** Vorgabe für `read_messages`, wenn kein Limit angegeben ist. */
export const AGENT_READ_DEFAULT_LIMIT = 20;

/** Eingabe von `post_message`: eine Nachricht in den Thread des Jobs (FR-MCP-02). */
export const PostMessageInput = z.object({
  text: z
    .string()
    .trim()
    .min(1, { error: "Der Text ist leer." })
    .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` }),
});
export type PostMessageInput = z.infer<typeof PostMessageInput>;

/** Länge des Base64-Texts, die für `IMAGE_MAX_BYTES` Rohbytes höchstens nötig ist. */
const IMAGE_BASE64_MAX_LENGTH = Math.ceil(IMAGE_MAX_BYTES / 3) * 4;

/**
 * Eingabe von `post_image` zwischen MCP-Server und Host/Server: das Bild als Base64 (FR-MCP-02). Den Typ bestimmt der
 * MCP-Server an den Magic Bytes, der Server prüft ihn nochmals.
 */
export const PostImageInput = z.object({
  data: z
    .string()
    .min(1, { error: "Das Bild ist leer." })
    .max(IMAGE_BASE64_MAX_LENGTH, { error: `Das Bild ist grösser als ${String(IMAGE_MAX_BYTES / 1024 / 1024)} MB.` })
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, { error: "Das Bild ist nicht gültig kodiert." }),
  mimeType: ImageMimeType,
  fileName: z.string().min(1).max(200),
  caption: z
    .string()
    .trim()
    .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` })
    .optional(),
});
export type PostImageInput = z.infer<typeof PostImageInput>;

/** Eingabe des MCP-Werkzeugs `post_image`, wie Claude es sieht: ein Dateipfad statt der Bytes. */
export const PostImageToolInput = z.object({
  path: z.string().min(1, { error: "Der Pfad ist leer." }).max(4096),
  caption: PostImageInput.shape.caption,
});
export type PostImageToolInput = z.infer<typeof PostImageToolInput>;

/** Felder von `ask_human` ohne die Prüfung über mehrere Felder (für das Eingabeschema des MCP-Werkzeugs). */
export const AskHumanFields = z.object({
  question: z
    .string()
    .trim()
    .min(1, { error: "Die Frage ist leer." })
    .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` }),
  mention: z.string().regex(HANDLE_PATTERN, { error: "Ungültiges Handle." }).optional(),
  /** 2 bis 4 vorgegebene Antworten (Titel und ein Satz, was dann geschieht); ohne Angabe nur freie Antwort. */
  options: z
    .array(QuestionOption)
    .min(QUESTION_OPTIONS_MIN, { error: `Mindestens ${String(QUESTION_OPTIONS_MIN)} Optionen oder gar keine.` })
    .max(QUESTION_OPTIONS_MAX, { error: `Höchstens ${String(QUESTION_OPTIONS_MAX)} Optionen.` })
    .optional(),
  /** Index der empfohlenen Option (ab 0). */
  recommended: z.number().int().min(0).max(QUESTION_OPTIONS_MAX - 1).optional(),
});

/**
 * Eingabe von `ask_human`: eine Frage an einen Menschen, optional mit @mention und Antwortoptionen (FR-MCP-03). Die
 * Frage erscheint im Thread des Jobs und im Hauptchat; Menschen wählen eine Option oder antworten frei.
 */
export const AskHumanInput = AskHumanFields.superRefine((input, ctx) => {
  if (input.recommended === undefined) {
    return;
  }
  if (input.options === undefined) {
    ctx.addIssue({ code: "custom", path: ["recommended"], message: "Eine Empfehlung braucht Optionen." });
  } else if (input.recommended >= input.options.length) {
    ctx.addIssue({ code: "custom", path: ["recommended"], message: `recommended zeigt auf keine Option (0 bis ${String(input.options.length - 1)}).` });
  }
});
export type AskHumanInput = z.output<typeof AskHumanInput>;

/** Eingabe von `read_messages`: weiterer Chat-Verlauf des Projekts, gefiltert (FR-MCP-05). */
export const ReadMessagesInput = z.object({
  scope: z.enum(["thread", "main"]),
  limit: z.number().int().min(1).max(AGENT_READ_MAX_LIMIT).default(AGENT_READ_DEFAULT_LIMIT),
  /** Cursor der vorigen Antwort (ältere Nachrichten). */
  before: z.string().regex(/^\d{1,18}$/, { error: "Ungültiger Cursor." }).optional(),
  /** Nur Nachrichten, die den Agent dieses Jobs erwähnen. */
  mentionsMe: z.boolean().default(false),
});
export type ReadMessagesInput = z.infer<typeof ReadMessagesInput>;

/** Ein Werkzeugaufruf mit seiner Eingabe; die Eingabe ist je Werkzeug typisiert. */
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
]);
export type AgentToolCall = z.infer<typeof AgentToolCall>;

/** Ergebnis von `post_message`: die gespeicherte Nachricht. */
export const PostMessageResult = z.object({ tool: z.literal("post_message"), messageId: z.uuid() });
export type PostMessageResult = z.infer<typeof PostMessageResult>;

/** Ergebnis von `post_image`: die gespeicherte Nachricht mit ihrem Bild. */
export const PostImageResult = z.object({ tool: z.literal("post_image"), messageId: z.uuid(), attachmentId: z.uuid() });
export type PostImageResult = z.infer<typeof PostImageResult>;

/** Ergebnis von `ask_human`: die Antwort eines Menschen aus dem Thread (FR-MCP-03). */
export const AskHumanResult = z.object({
  tool: z.literal("ask_human"),
  /** Die Antwort-Nachricht im Thread. */
  messageId: z.uuid(),
  answer: z.string().max(MESSAGE_MAX_LENGTH + 1000),
  /** Anzeigename des antwortenden Menschen. */
  author: z.string().nullable(),
  /** Index der gewählten Option; `null` bei einer freien Antwort. Ältere Server senden das Feld nicht. */
  choice: z.number().int().min(0).nullable().optional(),
});
export type AskHumanResult = z.infer<typeof AskHumanResult>;

/** Ergebnis von `read_messages`; `nextCursor` holt ältere Nachrichten (wie `GET …/messages`). */
export const ReadMessagesResult = z.object({
  tool: z.literal("read_messages"),
  messages: z.array(ChatMessage).max(AGENT_READ_MAX_LIMIT),
  nextCursor: z.string().nullable(),
});
export type ReadMessagesResult = z.infer<typeof ReadMessagesResult>;

export const AgentToolResult = z.discriminatedUnion("tool", [PostMessageResult, PostImageResult, AskHumanResult, ReadMessagesResult, RequestJobResult, ProposePlanResult, RetryJobResult, ReleaseJobResult, CloseJobResult, ClosePlanResult, MergeChangeSetResult, MemoryWriteResult]);
export type AgentToolResult = z.infer<typeof AgentToolResult>;

/** Antwort auf einen Werkzeugaufruf: Erfolg mit Ergebnis oder Fehler mit deutscher Meldung für Claude. */
export const AgentOutcome = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: AgentToolResult }),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(2000) }),
]);
export type AgentOutcome = z.infer<typeof AgentOutcome>;

/**
 * Ein Aufruf über den Job-Socket: die Werkzeuge des Servers (`AgentToolCall`) und die der Ablage (`FileToolCall`), die der
 * Host selbst per HTTP ausführt.
 */
export const AgentSocketCall = z.discriminatedUnion("tool", [...AgentToolCall.options, ...FileToolCall.options, ...BoardToolCall.options]);
export type AgentSocketCall = z.infer<typeof AgentSocketCall>;

export const AgentSocketResult = z.discriminatedUnion("tool", [...AgentToolResult.options, ListFilesResult, ReadFileResult, WriteFileResult, BoardReadResult, BoardViewResult, BoardEditResult]);
export type AgentSocketResult = z.infer<typeof AgentSocketResult>;

/** Antwort über den Job-Socket; eine `AgentOutcome` des Servers ist immer auch eine gültige `AgentSocketOutcome`. */
export const AgentSocketOutcome = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: AgentSocketResult }),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(2000) }),
]);
export type AgentSocketOutcome = z.infer<typeof AgentSocketOutcome>;

/** Anfrage über den Unix-Socket (MCP-Server → Host), eine JSON-Zeile. */
export const AgentSocketRequest = z.object({ requestId: z.uuid(), call: AgentSocketCall });
export type AgentSocketRequest = z.infer<typeof AgentSocketRequest>;

/** Antwort über den Unix-Socket (Host → MCP-Server), eine JSON-Zeile. */
export const AgentSocketResponse = z.object({ requestId: z.uuid(), outcome: AgentSocketOutcome });
export type AgentSocketResponse = z.infer<typeof AgentSocketResponse>;

/**
 * Werkzeugaufruf eines Jobs (Host → Server). `requestId` erzeugt der MCP-Server; der Server dedupliziert über
 * (jobId, requestId), damit ein Wiederholen nach einem Reconnect keine zweite Nachricht erzeugt.
 */
export const AgentRequestMessage = z.object({
  type: z.literal("agentRequest"),
  jobId: z.uuid(),
  requestId: z.uuid(),
  call: AgentToolCall,
});
export type AgentRequestMessage = z.infer<typeof AgentRequestMessage>;

/** Ergebnis eines Werkzeugaufrufs (Server → Host). Bei `ask_human` kommt sie erst, wenn ein Mensch geantwortet hat. */
export const AgentResponseMessage = z.object({
  type: z.literal("agentResponse"),
  jobId: z.uuid(),
  requestId: z.uuid(),
  outcome: AgentOutcome,
});
export type AgentResponseMessage = z.infer<typeof AgentResponseMessage>;
