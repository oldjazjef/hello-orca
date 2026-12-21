import type { JobOutputChunk, JobOutputKind } from "@orca/protocol";
import { z } from "zod";

// Evaluation of the output of `claude -p --output-format stream-json --verbose` (FR-JOB-06).
// Known events are translated in a typed way; everything else is not guessed but passed on as a general status entry.
// Every line is external input and goes only through Zod schemas (no assertions).

const TextBlock = z.looseObject({ type: z.literal("text"), text: z.string() });
const ToolUseBlock = z.looseObject({ type: z.literal("tool_use"), name: z.string(), input: z.unknown() });
const OtherBlock = z.looseObject({ type: z.string() });
const ContentBlock = z.union([TextBlock, ToolUseBlock, OtherBlock]);

const AssistantEvent = z.looseObject({
  type: z.literal("assistant"),
  /** Set for messages of a subagent. */
  parent_tool_use_id: z.string().nullable().optional(),
  message: z.looseObject({
    /** Token counters of this request; checked on their own (`contextTokensOf`). */
    usage: z.unknown().optional(),
    content: z.array(ContentBlock).optional(),
    error: z.string().optional(),
  }),
  /** Error kind of the CLI (e.g. `rate_limit`); at the level of the event, next to `message`. */
  error: z.string().optional(),
});

const RateLimitStatus = z.enum(["allowed", "allowed_warning", "rejected"]);

/** State of the subscription limit; `resetsAt` is Unix seconds. */
const RateLimitEvent = z.looseObject({
  type: z.literal("rate_limit_event"),
  rate_limit_info: z.looseObject({
    status: RateLimitStatus,
    resetsAt: z.number().optional(),
    rateLimitType: z.string().optional(),
    overageStatus: RateLimitStatus.optional(),
  }),
});

const SystemEvent = z.looseObject({ type: z.literal("system"), subtype: z.string().optional(), session_id: z.string().optional() });

/** Token counters in Claude's `result` event. */
const ClaudeUsage = z.looseObject({
  input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
  cache_creation_input_tokens: z.number().optional(),
  cache_read_input_tokens: z.number().optional(),
});

const ResultEvent = z.looseObject({
  type: z.literal("result"),
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  num_turns: z.number().optional(),
  session_id: z.string().optional(),
  total_cost_usd: z.number().optional(),
  usage: ClaudeUsage.optional(),
});

const KnownEvent = z.union([AssistantEvent, SystemEvent, ResultEvent, RateLimitEvent]);
const GenericEvent = z.looseObject({ type: z.string() });

/** Completion of a run, from the `result` event. */
export interface FinalResult {
  readonly isError: boolean;
  readonly subtype: string;
  readonly text: string | undefined;
  readonly numTurns: number | undefined;
}

/** Consumption of a run that a line reports (Claude: once in the `result`; Codex: per round); the executor sums it up. */
export interface UsageDelta {
  readonly costUsd?: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheTokens: number;
  /** The part of `cacheTokens` that was written; `null`/missing = the CLI does not say. */
  readonly cacheWriteTokens?: number | null;
}

export interface ParsedLine {
  /** Session of the CLI, if the line names it (for resuming). */
  readonly sessionId?: string;
  /** Size of the main conversation after this request, if the line names it. */
  readonly contextTokens?: number;
  /** Costs and tokens, if the line names them. */
  readonly usage?: UsageDelta;
  readonly chunks: readonly JobOutputChunk[];
  readonly final: FinalResult | undefined;
  /** The line reports a reached usage limit of the CLI (FR-RUN-09). */
  readonly usageLimit: boolean;
  /** Time at which the usage limit is reset, as far as the line names it. */
  readonly usageLimitResetsAt?: Date;
  /** The line starts a new round (only for CLIs that do not enforce the round limit themselves). */
  readonly turnStarted?: boolean;
}

const USAGE_LIMIT_PATTERN =
  /usage limit reached|nutzungslimit|claude ai usage limit|you['’]ve hit your (?:usage )?limit|you['’]ve reached your .*limit/i;
const MAX_TOOL_SUMMARY = 160;

/** Detects the message that the CLI's usage limit is reached. */
export function isUsageLimitText(text: string): boolean {
  return USAGE_LIMIT_PATTERN.test(text);
}

/** Error chunk for a text; on a usage limit with the keyword "Usage limit" (FR-RUN-09). */
export function errorOutput(text: string): { readonly chunk: JobOutputChunk; readonly usageLimit: boolean } {
  if (isUsageLimitText(text)) {
    return { chunk: { kind: "error", text: `Usage limit reached: ${text}` }, usageLimit: true };
  }
  return { chunk: { kind: "error", text }, usageLimit: false };
}

function chunk(kind: JobOutputKind, text: string): JobOutputChunk {
  return { kind, text };
}

/** `JSON.stringify` for arbitrary values; `undefined` for values without a JSON form (e.g. a function). */
function stringifyOrUndefined(value: unknown): string | undefined {
  const json: string | undefined = JSON.stringify(value);
  return json;
}

/** Short, readable summary of the tool input; unreadable values are omitted. */
export function summarizeToolInput(input: unknown): string {
  const json = stringifyOrUndefined(input);
  if (json === undefined || json === "{}" || json === "null") {
    return "";
  }
  return json.length > MAX_TOOL_SUMMARY ? `${json.slice(0, MAX_TOOL_SUMMARY)} …` : json;
}

/**
 * Translates a line of the stream output. Empty lines yield nothing; non-JSON lines are passed on as text or (on a
 * usage limit) as an error. Unknown JSON events are noted as a status chunk with their type.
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
          chunks: event.subtype === "init" ? [chunk("status", "Session started.")] : [],
          final: undefined,
          usageLimit: false,
          ...(event.subtype === "init" && event.session_id !== undefined ? { sessionId: event.session_id } : {}),
        };
      case "result":
        return resultLine(event);
      case "rate_limit_event":
        return rateLimitLine(event);
    }
  }

  const generic = GenericEvent.safeParse(json);
  const label = generic.success ? `Event "${generic.data.type}"` : "Unknown event";
  return { chunks: [chunk("status", label)], final: undefined, usageLimit: false };
}

function assistantLine(event: z.infer<typeof AssistantEvent>): ParsedLine {
  const chunks: JobOutputChunk[] = [];
  const texts: string[] = [];
  let usageLimit = false;
  for (const block of event.message.content ?? []) {
    const text = TextBlock.safeParse(block);
    if (text.success) {
      if (text.data.text.trim() !== "") {
        texts.push(text.data.text);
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
  const errors = [event.message.error, event.error].filter((error) => error !== undefined);
  for (const error of errors) {
    const { chunk: errorOut, usageLimit: limit } = errorOutput(`CLI error: ${error}`);
    chunks.push(errorOut);
    usageLimit ||= limit;
  }
  // `error: "rate_limit"` alone can also be a brief throttling: only the message text makes it a limit.
  if (errors.length > 0 && !usageLimit) {
    usageLimit = texts.some((text) => isUsageLimitText(text));
  }
  const contextTokens = event.parent_tool_use_id == null ? contextTokensOf(event.message.usage) : undefined;
  return { chunks, final: undefined, usageLimit, ...(contextTokens === undefined ? {} : { contextTokens }) };
}

/** Size of the conversation after a request: all input (new, written to and read from the cache) plus the answer. */
function contextTokensOf(raw: unknown): number | undefined {
  const usage = ClaudeUsage.safeParse(raw);
  if (!usage.success) {
    return undefined;
  }
  const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } = usage.data;
  const total = (input_tokens ?? 0) + (cache_creation_input_tokens ?? 0) + (cache_read_input_tokens ?? 0) + (output_tokens ?? 0);
  return total > 0 ? total : undefined;
}

/** The event `rate_limit_event`: only a rejected request without extra usage is a usage limit. */
function rateLimitLine(event: z.infer<typeof RateLimitEvent>): ParsedLine {
  const info = event.rate_limit_info;
  const covered = info.overageStatus === "allowed" || info.overageStatus === "allowed_warning";
  if (info.status !== "rejected" || covered) {
    return { chunks: [], final: undefined, usageLimit: false };
  }
  const resetsAt = info.resetsAt === undefined ? undefined : new Date(info.resetsAt * 1000);
  const valid = resetsAt !== undefined && !Number.isNaN(resetsAt.getTime()) ? resetsAt : undefined;
  const type = info.rateLimitType === undefined ? "" : ` (${info.rateLimitType})`;
  const reset = valid === undefined ? "" : `, reset ${valid.toISOString()}`;
  return {
    chunks: [chunk("error", `Usage limit reached${type}${reset}`)],
    final: undefined,
    usageLimit: true,
    ...(valid === undefined ? {} : { usageLimitResetsAt: valid }),
  };
}

function resultLine(event: z.infer<typeof ResultEvent>): ParsedLine {
  const subtype = event.subtype ?? "";
  const isError = event.is_error === true || subtype.startsWith("error");
  const final: FinalResult = { isError, subtype, text: event.result, numTurns: event.num_turns };
  const usage = event.usage;
  const reported = {
    ...(event.session_id === undefined ? {} : { sessionId: event.session_id }),
    ...(usage === undefined && event.total_cost_usd === undefined
      ? {}
      : {
          usage: {
            ...(event.total_cost_usd === undefined ? {} : { costUsd: event.total_cost_usd }),
            inputTokens: usage?.input_tokens ?? 0,
            outputTokens: usage?.output_tokens ?? 0,
            cacheTokens: (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0),
            cacheWriteTokens: usage?.cache_creation_input_tokens ?? null,
          },
        }),
  };
  if (!isError) {
    return { chunks: [chunk("status", "Run finished.")], final, usageLimit: false, ...reported };
  }
  const text = event.result ?? (subtype === "" ? "Unknown error" : subtype);
  const { chunk: errorOut, usageLimit } = errorOutput(text);
  return { chunks: [errorOut], final, usageLimit, ...reported };
}

/** Splits incoming pieces of text into complete lines; the rest waits for the next piece. */
export class LineSplitter {
  private pending = "";

  push(text: string): string[] {
    const parts = `${this.pending}${text}`.split("\n");
    this.pending = parts.pop() ?? "";
    return parts;
  }

  /** Returns the incomplete remainder at the end of the process. */
  flush(): string[] {
    const rest = this.pending;
    this.pending = "";
    return rest === "" ? [] : [rest];
  }
}
