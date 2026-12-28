import { z } from "zod";
import type { Member, Provider } from "./config.js";

// How the two CLIs are called and how their JSONL output is read. Flags as in apps/host (job-plan.ts, codex-plan.ts).

const CLAUDE_READ_TOOLS = "Read,Glob,Grep,WebSearch,WebFetch";

export interface Invocation {
  readonly command: string;
  readonly args: string[];
}

export function invocation(member: Member, sessionId: string | undefined): Invocation {
  if (member.cli === "claude") {
    const access =
      member.access === "read"
        ? // Only these tools exist, and MCP servers of the user's own configuration are left out.
          ["--tools", CLAUDE_READ_TOOLS, "--permission-mode", "dontAsk", "--strict-mcp-config", "--allowedTools", CLAUDE_READ_TOOLS]
        : member.access === "edit"
          ? ["--permission-mode", "acceptEdits", ...(member.commands === undefined || member.commands.length === 0 ? [] : ["--allowedTools", member.commands.map((prefix) => `Bash(${prefix}:*)`).join(",")])]
          : ["--dangerously-skip-permissions"];
    return {
      command: "claude",
      args: [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        ...(member.model === undefined ? [] : ["--model", member.model]),
        ...(member.effort === undefined ? [] : ["--effort", member.effort]),
        ...access,
        ...(sessionId === undefined ? [] : ["--resume", sessionId]),
      ],
    };
  }
  const access =
    member.access === "full" ? ["--dangerously-bypass-approvals-and-sandbox"] : ["--sandbox", member.access === "read" ? "read-only" : "workspace-write"];
  return {
    command: "codex",
    args: [
      "exec",
      "--json",
      "--skip-git-repo-check",
      ...(member.model === undefined ? [] : ["--model", member.model]),
      ...(member.effort === undefined ? [] : ["-c", `model_reasoning_effort="${member.effort}"`]),
      ...access,
      "-c",
      'approval_policy="never"',
      // All options above belong to `exec` and stand before the subcommand.
      ...(sessionId === undefined ? [] : ["resume", sessionId]),
      // `-` reads the prompt from stdin.
      "-",
    ],
  };
}

export interface Parsed {
  readonly sessionId?: string;
  /** Readable progress for the log. */
  readonly log?: string;
  /** The final answer so far; the last one wins. */
  readonly result?: string;
  readonly error?: string;
}

const Block = z.looseObject({ type: z.string(), text: z.string().optional(), name: z.string().optional(), input: z.unknown() });
const ClaudeEvent = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  session_id: z.string().optional(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  message: z.looseObject({ content: z.array(Block).optional() }).optional(),
});
const CodexEvent = z.looseObject({
  type: z.string(),
  thread_id: z.string().optional(),
  message: z.string().optional(),
  error: z.looseObject({ message: z.string().optional() }).optional(),
  item: z.looseObject({ type: z.string(), text: z.string().optional(), command: z.string().optional(), tool: z.string().optional() }).optional(),
});

function parseClaude(json: unknown): Parsed {
  const event = ClaudeEvent.safeParse(json);
  if (!event.success) {
    return {};
  }
  const { type, subtype, session_id: sessionId, is_error: isError, result, message } = event.data;
  const session = sessionId === undefined ? {} : { sessionId };
  if (type === "assistant") {
    const lines = (message?.content ?? []).flatMap((block) =>
      block.type === "text" && block.text !== undefined ? [block.text] : block.type === "tool_use" ? [`> ${block.name ?? "tool"} ${JSON.stringify(block.input ?? {}).slice(0, 160)}`] : [],
    );
    return { ...session, ...(lines.length === 0 ? {} : { log: lines.join("\n") }) };
  }
  if (type === "result") {
    if (isError === true || (subtype ?? "").startsWith("error")) {
      return { ...session, error: result ?? subtype ?? "Unknown error" };
    }
    return { ...session, result: result ?? "" };
  }
  return session;
}

function parseCodex(json: unknown): Parsed {
  const event = CodexEvent.safeParse(json);
  if (!event.success) {
    return {};
  }
  const { type, thread_id: threadId, item, error, message } = event.data;
  if (type === "thread.started" && threadId !== undefined) {
    return { sessionId: threadId };
  }
  if (type === "item.completed" && item?.type === "agent_message") {
    return { log: item.text ?? "", result: item.text ?? "" };
  }
  if (type === "item.started" && item !== undefined && (item.command !== undefined || item.tool !== undefined)) {
    return { log: `> ${item.command ?? item.tool ?? ""}` };
  }
  if (type === "turn.failed") {
    return { error: error?.message ?? "Unknown error" };
  }
  if (type === "error" && message !== undefined) {
    // Codex also reports retries as errors; only `turn.failed` ends a run.
    return { log: message };
  }
  return {};
}

export function parseLine(cli: Provider, line: string): Parsed {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return line.trim() === "" ? {} : { log: line };
  }
  return cli === "claude" ? parseClaude(json) : parseCodex(json);
}
