import type { JobOutputChunk } from "@orca/protocol";
import { z } from "zod";
import { type FinalResult, isUsageLimitText, type ParsedLine } from "./stream-json.js";

// Evaluation of the output of `codex exec --json` (JSONL, FR-JOB-06). Every line is external input and goes only through
// Zod schemas. The event names (`thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.started`,
// `item.completed`, `error`) and the item types (`agent_message`, `command_execution`, `mcp_tool_call`, `file_change`,
// `error`) come from the binary of @openai/codex 0.174.0. Unknown events and item types are passed on as a
// status entry with their name, not guessed.

/** The wording with which Codex reports a reached usage limit, in addition to Claude's patterns. */
const CODEX_USAGE_LIMIT_PATTERN = /hit your usage limit|usage limit reached|nutzungslimit/i;

/** Detects a reached usage limit in a Codex message. */
export function isCodexUsageLimitText(text: string): boolean {
  return CODEX_USAGE_LIMIT_PATTERN.test(text) || isUsageLimitText(text);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const RESET_TIME_PATTERN = /try again at (?:([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?, (\d{4}) )?(\d{1,2}):(\d{2})\s*(AM|PM)/i;
/** Tolerance up to which a time of day from today still counts as today (clock deviation between container and host). */
const SAME_DAY_TOLERANCE_MS = 5 * 60_000;
const DAY_MS = 24 * 3_600_000;

/**
 * Reads the time from Codex's usage limit message ("… try again at 3:04 PM." or "… at Dec 9th, 2026
 * 3:04 PM."). Codex states the container's local time; hello-orca starts Codex with `TZ=UTC`, so the time counts as UTC. Without a
 * date today is meant, or tomorrow if the time is already well past. Without a time ("try again later")
 * the result is `undefined`.
 */
export function parseCodexResetTime(text: string, now: Date): Date | undefined {
  const match = RESET_TIME_PATTERN.exec(text);
  if (match === null) {
    return undefined;
  }
  const [, monthName, day, year, hourText, minuteText, meridiem] = match;
  const hour12 = Number(hourText);
  const minute = Number(minuteText);
  if (hour12 < 1 || hour12 > 12 || minute > 59) {
    return undefined;
  }
  const hour = (hour12 % 12) + (meridiem?.toUpperCase() === "PM" ? 12 : 0);
  if (monthName === undefined || day === undefined || year === undefined) {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute);
    return new Date(today < now.getTime() - SAME_DAY_TOLERANCE_MS ? today + DAY_MS : today);
  }
  const month = MONTHS.indexOf(monthName.toLowerCase());
  if (month < 0) {
    return undefined;
  }
  return new Date(Date.UTC(Number(year), month, Number(day), hour, minute));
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
const ThreadStartedEvent = z.looseObject({ type: z.literal("thread.started"), thread_id: z.string().optional() });
const TurnStartedEvent = z.looseObject({ type: z.literal("turn.started") });
const TurnCompletedEvent = z.looseObject({
  type: z.literal("turn.completed"),
  usage: z.looseObject({ input_tokens: z.number().optional(), cached_input_tokens: z.number().optional(), cache_write_input_tokens: z.number().optional(), output_tokens: z.number().optional() }).optional(),
});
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

/** Error or status entry for a Codex message; a usage limit is always reported as an error with a keyword (FR-RUN-09). */
function messageOutput(
  kind: "status" | "error",
  value: string,
): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean; readonly usageLimitResetsAt?: Date } {
  if (isCodexUsageLimitText(value)) {
    const resetsAt = parseCodexResetTime(value, new Date());
    return {
      chunk: { kind: "error", text: `Usage limit reached: ${value}` },
      usageLimit: true,
      ...(resetsAt === undefined ? {} : { usageLimitResetsAt: resetsAt }),
    };
  }
  return { chunk: text(kind, value), usageLimit: false };
}

/** A line of Codex's standard error output: connection log is status, a usage limit is an error. */
export function codexStderrOutput(line: string): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean; readonly usageLimitResetsAt?: Date } {
  return messageOutput("status", line);
}

/** Translates lines of `codex exec --json`; keeps only the last agent message (final report) as state. */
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
      const { chunk, usageLimit, usageLimitResetsAt } = messageOutput("status", entry.message ?? "Unknown message from Codex");
      return { chunks: [chunk], final: undefined, usageLimit, ...(usageLimitResetsAt === undefined ? {} : { usageLimitResetsAt }) };
    }
    if (kind === "item.started") {
      switch (entry.type) {
        case "command_execution":
          return { chunks: [text("tool", entry.command ?? "Command")], final: undefined, usageLimit: false };
        case "mcp_tool_call":
          return { chunks: [text("tool", `${entry.server ?? "mcp"}.${entry.tool ?? "tool"}`)], final: undefined, usageLimit: false };
        case "file_change":
          return { chunks: [text("tool", "File change")], final: undefined, usageLimit: false };
        case "agent_message":
        case "reasoning":
        case "todo_list":
          return { chunks: [], final: undefined, usageLimit: false };
        default:
          return { chunks: [text("status", `Event "${kind}": ${entry.type}`)], final: undefined, usageLimit: false };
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
        return { chunks: [text("status", "Session started.")], final: undefined, usageLimit: false, ...(event.thread_id === undefined ? {} : { sessionId: event.thread_id }) };
      case "turn.started":
        return { chunks: [], final: undefined, usageLimit: false, turnStarted: true };
      case "turn.completed": {
        const final: FinalResult = { isError: false, subtype: "", text: lastMessage, numTurns: undefined };
        const usage = event.usage;
        // Codex states no costs, only tokens. Its input includes what was read from and written to the cache.
        const cached = usage?.cached_input_tokens ?? 0;
        const written = usage?.cache_write_input_tokens;
        const reported =
          usage === undefined
            ? {}
            : {
                usage: {
                  inputTokens: Math.max(0, (usage.input_tokens ?? 0) - cached - (written ?? 0)),
                  outputTokens: usage.output_tokens ?? 0,
                  cacheTokens: cached + (written ?? 0),
                  cacheWriteTokens: written ?? null,
                },
              };
        return { chunks: [text("status", "Run finished.")], final, usageLimit: false, ...reported };
      }
      case "turn.failed": {
        const message = event.error?.message ?? "Unknown error";
        const { chunk, usageLimit, usageLimitResetsAt } = messageOutput("error", message);
        return {
          chunks: [chunk],
          final: { isError: true, subtype: "turn.failed", text: message, numTurns: undefined },
          usageLimit,
          ...(usageLimitResetsAt === undefined ? {} : { usageLimitResetsAt }),
        };
      }
      case "error": {
        const message = event.message ?? "Unknown error";
        const { chunk, usageLimit, usageLimitResetsAt } = message.startsWith("Reconnecting...") ? messageOutput("status", message) : messageOutput("error", message);
        return { chunks: [chunk], final: undefined, usageLimit, ...(usageLimitResetsAt === undefined ? {} : { usageLimitResetsAt }) };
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
        if (isCodexUsageLimitText(trimmed)) {
          const { chunk, usageLimit, usageLimitResetsAt } = messageOutput("error", trimmed);
          return { chunks: [chunk], final: undefined, usageLimit, ...(usageLimitResetsAt === undefined ? {} : { usageLimitResetsAt }) };
        }
        return { chunks: [text("text", trimmed)], final: undefined, usageLimit: false };
      }
      const parsed = parseEvent(json);
      if (parsed !== undefined) {
        return parsed;
      }
      const generic = GenericEvent.safeParse(json);
      const label = generic.success ? `Event "${generic.data.type}"` : "Unknown event";
      return { chunks: [text("status", label)], final: undefined, usageLimit: false };
    },
  };
}
