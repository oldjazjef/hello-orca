import type { JobOutputChunk } from "@orca/protocol";
import { z } from "zod";
import { type FinalResult, isUsageLimitText, type ParsedLine } from "./stream-json.js";

// Auswertung der Ausgabe von `codex exec --json` (JSONL, FR-JOB-06). Jede Zeile ist externe Eingabe und geht nur über
// Zod-Schemas. Die Ereignisnamen (`thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.started`,
// `item.completed`, `error`) und die Item-Typen (`agent_message`, `command_execution`, `mcp_tool_call`, `file_change`,
// `error`) stammen aus dem Binary von @openai/codex 0.174.0. Unbekannte Ereignisse und Item-Typen werden als
// Status-Eintrag mit ihrem Namen weitergereicht, nicht geraten.

/** Die Formulierung, mit der Codex ein erreichtes Nutzungslimit meldet, zusätzlich zu den Mustern von Claude. */
const CODEX_USAGE_LIMIT_PATTERN = /hit your usage limit|usage limit reached|nutzungslimit/i;

/** Erkennt ein erreichtes Nutzungslimit in einer Codex-Meldung. */
export function isCodexUsageLimitText(text: string): boolean {
  return CODEX_USAGE_LIMIT_PATTERN.test(text) || isUsageLimitText(text);
}

const CodexItem = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  command: z.string().optional(),
  server: z.string().optional(),
  tool: z.string().optional(),
  message: z.string().optional(),
});

const ItemEvent = z.looseObject({ type: z.enum(["item.started", "item.completed"]), item: CodexItem });
const ThreadStartedEvent = z.looseObject({ type: z.literal("thread.started") });
const TurnStartedEvent = z.looseObject({ type: z.literal("turn.started") });
const TurnCompletedEvent = z.looseObject({ type: z.literal("turn.completed") });
const TurnFailedEvent = z.looseObject({
  type: z.literal("turn.failed"),
  error: z.looseObject({ message: z.string().optional() }).optional(),
});
const ErrorEvent = z.looseObject({ type: z.literal("error"), message: z.string().optional() });

const KnownEvent = z.union([ItemEvent, ThreadStartedEvent, TurnStartedEvent, TurnCompletedEvent, TurnFailedEvent, ErrorEvent]);
const GenericEvent = z.looseObject({ type: z.string() });

function text(kind: JobOutputChunk["kind"], value: string): JobOutputChunk {
  return { kind, text: value };
}

/** Fehler- oder Statuseintrag für eine Codex-Meldung; ein Nutzungslimit wird immer als Fehler mit Schlüsselwort gemeldet (FR-RUN-09). */
function messageOutput(kind: "status" | "error", value: string): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean } {
  if (isCodexUsageLimitText(value)) {
    return { chunk: { kind: "error", text: `Nutzungslimit erreicht: ${value}` }, usageLimit: true };
  }
  return { chunk: text(kind, value), usageLimit: false };
}

/** Eine Zeile der Standardfehlerausgabe von Codex: Verbindungsprotokoll ist Status, ein Nutzungslimit ist ein Fehler. */
export function codexStderrOutput(line: string): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean } {
  return messageOutput("status", line);
}

/** Übersetzt Zeilen von `codex exec --json`; hält als Zustand nur die letzte Agent-Nachricht (Abschlussbericht). */
export interface CodexLineParser {
  parseLine(line: string): ParsedLine;
}

export function createCodexParser(): CodexLineParser {
  let lastMessage: string | undefined;

  function item(event: z.infer<typeof ItemEvent>): ParsedLine {
    const { type: kind, item: entry } = event;
    if (kind === "item.completed" && entry.type === "agent_message") {
      const body = entry.text ?? "";
      lastMessage = body === "" ? lastMessage : body;
      return { chunks: body.trim() === "" ? [] : [text("text", body)], final: undefined, usageLimit: false };
    }
    if (kind === "item.completed" && entry.type === "error") {
      const { chunk, usageLimit } = messageOutput("status", entry.message ?? "Unbekannte Meldung von Codex");
      return { chunks: [chunk], final: undefined, usageLimit };
    }
    if (kind === "item.started") {
      switch (entry.type) {
        case "command_execution":
          return { chunks: [text("tool", entry.command ?? "Befehl")], final: undefined, usageLimit: false };
        case "mcp_tool_call":
          return { chunks: [text("tool", `${entry.server ?? "mcp"}.${entry.tool ?? "tool"}`)], final: undefined, usageLimit: false };
        case "file_change":
          return { chunks: [text("tool", "Dateiänderung")], final: undefined, usageLimit: false };
        case "agent_message":
        case "reasoning":
        case "todo_list":
          return { chunks: [], final: undefined, usageLimit: false };
        default:
          return { chunks: [text("status", `Ereignis «${kind}»: ${entry.type}`)], final: undefined, usageLimit: false };
      }
    }
    return { chunks: [], final: undefined, usageLimit: false };
  }

  function parseEvent(json: unknown): ParsedLine | undefined {
    const known = KnownEvent.safeParse(json);
    if (!known.success) {
      return undefined;
    }
    const event = known.data;
    switch (event.type) {
      case "item.started":
      case "item.completed":
        return item(event);
      case "thread.started":
        return { chunks: [text("status", "Sitzung gestartet.")], final: undefined, usageLimit: false };
      case "turn.started":
        return { chunks: [], final: undefined, usageLimit: false, turnStarted: true };
      case "turn.completed": {
        const final: FinalResult = { isError: false, subtype: "", text: lastMessage, numTurns: undefined };
        return { chunks: [text("status", "Lauf beendet.")], final, usageLimit: false };
      }
      case "turn.failed": {
        const message = event.error?.message ?? "Unbekannter Fehler";
        const { chunk, usageLimit } = messageOutput("error", message);
        return { chunks: [chunk], final: { isError: true, subtype: "turn.failed", text: message, numTurns: undefined }, usageLimit };
      }
      case "error": {
        const message = event.message ?? "Unbekannter Fehler";
        const { chunk, usageLimit } = message.startsWith("Reconnecting...") ? messageOutput("status", message) : messageOutput("error", message);
        return { chunks: [chunk], final: undefined, usageLimit };
      }
    }
  }

  return {
    parseLine(line: string): ParsedLine {
      const trimmed = line.trim();
      if (trimmed === "") {
        return { chunks: [], final: undefined, usageLimit: false };
      }
      let json: unknown;
      try {
        json = JSON.parse(trimmed);
      } catch {
        const { chunk, usageLimit } = isCodexUsageLimitText(trimmed) ? messageOutput("error", trimmed) : { chunk: text("text", trimmed), usageLimit: false };
        return { chunks: [chunk], final: undefined, usageLimit };
      }
      const parsed = parseEvent(json);
      if (parsed !== undefined) {
        return parsed;
      }
      const generic = GenericEvent.safeParse(json);
      const label = generic.success ? `Ereignis «${generic.data.type}»` : "Unbekanntes Ereignis";
      return { chunks: [text("status", label)], final: undefined, usageLimit: false };
    },
  };
}
