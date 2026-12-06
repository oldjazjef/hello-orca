import type { JobOutputChunk, JobOutputKind } from "@orca/protocol";
import { z } from "zod";

// Auswertung der Ausgabe von `claude -p --output-format stream-json --verbose` (FR-JOB-06).
// Bekannte Ereignisse werden typisiert übersetzt; alles andere wird nicht geraten, sondern als allgemeiner Statuseintrag
// weitergereicht. Jede Zeile ist externe Eingabe und geht nur über Zod-Schemas (keine Assertions).

const TextBlock = z.looseObject({ type: z.literal("text"), text: z.string() });
const ToolUseBlock = z.looseObject({ type: z.literal("tool_use"), name: z.string(), input: z.unknown() });
const OtherBlock = z.looseObject({ type: z.string() });
const ContentBlock = z.union([TextBlock, ToolUseBlock, OtherBlock]);

const AssistantEvent = z.looseObject({
  type: z.literal("assistant"),
  message: z.looseObject({
    content: z.array(ContentBlock).optional(),
    error: z.string().optional(),
  }),
});

const SystemEvent = z.looseObject({ type: z.literal("system"), subtype: z.string().optional() });

const ResultEvent = z.looseObject({
  type: z.literal("result"),
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  num_turns: z.number().optional(),
});

const KnownEvent = z.union([AssistantEvent, SystemEvent, ResultEvent]);
const GenericEvent = z.looseObject({ type: z.string() });

/** Abschluss eines Laufs, aus dem `result`-Ereignis. */
export interface FinalResult {
  readonly isError: boolean;
  readonly subtype: string;
  readonly text: string | undefined;
  readonly numTurns: number | undefined;
}

export interface ParsedLine {
  readonly chunks: readonly JobOutputChunk[];
  readonly final: FinalResult | undefined;
  /** Die Zeile meldet ein erreichtes Nutzungslimit der CLI (FR-RUN-09). */
  readonly usageLimit: boolean;
  /** Die Zeile beginnt eine neue Runde (nur für CLIs, die das Rundenlimit nicht selbst durchsetzen). */
  readonly turnStarted?: boolean;
}

const USAGE_LIMIT_PATTERN = /usage limit reached|nutzungslimit|claude ai usage limit/i;
const MAX_TOOL_SUMMARY = 160;

/** Erkennt die Meldung, dass das Nutzungslimit der CLI erreicht ist. */
export function isUsageLimitText(text: string): boolean {
  return USAGE_LIMIT_PATTERN.test(text);
}

/** Fehler-Chunk für einen Text; bei einem Nutzungslimit mit dem Schlüsselwort «Nutzungslimit» (FR-RUN-09). */
export function errorOutput(text: string): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean } {
  if (isUsageLimitText(text)) {
    return { chunk: { kind: "error", text: `Nutzungslimit erreicht: ${text}` }, usageLimit: true };
  }
  return { chunk: { kind: "error", text }, usageLimit: false };
}

function chunk(kind: JobOutputKind, text: string): JobOutputChunk {
  return { kind, text };
}

/** `JSON.stringify` für beliebige Werte; `undefined` für Werte ohne JSON-Form (z. B. eine Funktion). */
function stringifyOrUndefined(value: unknown): string | undefined {
  const json: string | undefined = JSON.stringify(value);
  return json;
}

/** Kurze, lesbare Zusammenfassung der Werkzeug-Eingabe; unlesbare Werte werden weggelassen. */
export function summarizeToolInput(input: unknown): string {
  const json = stringifyOrUndefined(input);
  if (json === undefined || json === "{}" || json === "null") {
    return "";
  }
  return json.length > MAX_TOOL_SUMMARY ? `${json.slice(0, MAX_TOOL_SUMMARY)} …` : json;
}

/**
 * Übersetzt eine Zeile der Stream-Ausgabe. Leere Zeilen liefern nichts; Nicht-JSON-Zeilen werden als Text bzw. (bei
 * Nutzungslimit) als Fehler weitergegeben. Unbekannte JSON-Ereignisse werden als Status-Chunk mit ihrem Typ notiert.
 */
export function parseStreamLine(line: string): ParsedLine {
  const trimmed = line.trim();
  if (trimmed === "") {
    return { chunks: [], final: undefined, usageLimit: false };
  }
  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    if (isUsageLimitText(trimmed)) {
      return { chunks: [errorOutput(trimmed).chunk], final: undefined, usageLimit: true };
    }
    return { chunks: [chunk("text", trimmed)], final: undefined, usageLimit: false };
  }

  const known = KnownEvent.safeParse(json);
  if (known.success) {
    const event = known.data;
    switch (event.type) {
      case "assistant":
        return assistantLine(event);
      case "system":
        return {
          chunks: event.subtype === "init" ? [chunk("status", "Sitzung gestartet.")] : [],
          final: undefined,
          usageLimit: false,
        };
      case "result":
        return resultLine(event);
    }
  }

  const generic = GenericEvent.safeParse(json);
  const label = generic.success ? `Ereignis «${generic.data.type}»` : "Unbekanntes Ereignis";
  return { chunks: [chunk("status", label)], final: undefined, usageLimit: false };
}

function assistantLine(event: z.infer<typeof AssistantEvent>): ParsedLine {
  const chunks: JobOutputChunk[] = [];
  let usageLimit = false;
  for (const block of event.message.content ?? []) {
    const text = TextBlock.safeParse(block);
    if (text.success) {
      if (text.data.text.trim() !== "") {
        chunks.push(chunk("text", text.data.text));
      }
      continue;
    }
    const tool = ToolUseBlock.safeParse(block);
    if (tool.success) {
      const summary = summarizeToolInput(tool.data.input);
      chunks.push(chunk("tool", summary === "" ? tool.data.name : `${tool.data.name} ${summary}`));
    }
  }
  if (event.message.error !== undefined) {
    const { chunk: errorOut, usageLimit: limit } = errorOutput(`Fehler der CLI: ${event.message.error}`);
    chunks.push(errorOut);
    usageLimit = limit;
  }
  return { chunks, final: undefined, usageLimit };
}

function resultLine(event: z.infer<typeof ResultEvent>): ParsedLine {
  const subtype = event.subtype ?? "";
  const isError = event.is_error === true || subtype.startsWith("error");
  const final: FinalResult = { isError, subtype, text: event.result, numTurns: event.num_turns };
  if (!isError) {
    return { chunks: [chunk("status", "Lauf beendet.")], final, usageLimit: false };
  }
  const text = event.result ?? (subtype === "" ? "Unbekannter Fehler" : subtype);
  const { chunk: errorOut, usageLimit } = errorOutput(text);
  return { chunks: [errorOut], final, usageLimit };
}

/** Zerlegt eingehende Textstücke in vollständige Zeilen; der Rest wartet auf das nächste Stück. */
export class LineSplitter {
  private pending = "";

  push(text: string): string[] {
    const parts = `${this.pending}${text}`.split("\n");
    this.pending = parts.pop() ?? "";
    return parts;
  }

  /** Gibt den unvollständigen Rest am Ende des Prozesses zurück. */
  flush(): string[] {
    const rest = this.pending;
    this.pending = "";
    return rest === "" ? [] : [rest];
  }
}
