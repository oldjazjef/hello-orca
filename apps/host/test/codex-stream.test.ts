import { describe, expect, it } from "vitest";
import { createCodexParser, isCodexUsageLimitText, parseCodexResetTime } from "../src/codex-stream.js";

function lines(...entries: string[]) {
  const parser = createCodexParser();
  return entries.map((entry) => parser.parseLine(entry));
}

describe("Codex: evaluation of codex exec --json", () => {
  it("translates session start, round, agent message and command", () => {
    const [started, turn, message, command] = lines(
      '{"type":"thread.started","thread_id":"t1"}',
      '{"type":"turn.started"}',
      '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"Done."}}',
      '{"type":"item.started","item":{"id":"i2","type":"command_execution","command":"ls -la","status":"in_progress"}}',
    );
    expect(started?.chunks).toEqual([{ kind: "status", text: "Session started." }]);
    expect(turn?.turnStarted).toBe(true);
    expect(turn?.chunks).toEqual([]);
    expect(message?.chunks).toEqual([{ kind: "text", text: "Done." }]);
    expect(command?.chunks).toEqual([{ kind: "tool", text: "ls -la" }]);
  });

  it("shows MCP tool calls as server.tool and file changes as a tool", () => {
    const [mcp, file] = lines(
      '{"type":"item.started","item":{"id":"i3","type":"mcp_tool_call","server":"orca","tool":"post_message","arguments":{}}}',
      '{"type":"item.started","item":{"id":"i4","type":"file_change","changes":[]}}',
    );
    expect(mcp?.chunks).toEqual([{ kind: "tool", text: "orca.post_message" }]);
    expect(file?.chunks).toEqual([{ kind: "tool", text: "File change" }]);
  });

  it("delivers the completion with the last agent message as the report", () => {
    const parsed = lines(
      '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"First step."}}',
      '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"All done."}}',
      '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}',
    );
    expect(parsed[2]?.final).toEqual({ isError: false, subtype: "", text: "All done.", numTurns: undefined });
    expect(parsed[2]?.chunks).toEqual([{ kind: "status", text: "Run finished." }]);
  });

  it("reports turn.failed as an error with completion", () => {
    const [failed] = lines('{"type":"turn.failed","error":{"message":"Model not available"}}');
    expect(failed?.final?.isError).toBe(true);
    expect(failed?.chunks).toEqual([{ kind: "error", text: "Model not available" }]);
    expect(failed?.usageLimit).toBe(false);
  });

  it("detects a reached usage limit in turn.failed and in error messages (FR-RUN-09)", () => {
    const [failed, error] = lines(
      '{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit. Try again later."}}',
      '{"type":"error","message":"usage limit reached for this plan"}',
    );
    expect(failed?.usageLimit).toBe(true);
    expect(failed?.chunks[0]?.text.startsWith("Usage limit reached:")).toBe(true);
    expect(error?.usageLimit).toBe(true);
    expect(isCodexUsageLimitText("hit your usage limit")).toBe(true);
    expect(isCodexUsageLimitText("all fine")).toBe(false);
  });

  it("treats connection messages as status, other errors as errors", () => {
    const [reconnect, other] = lines(
      '{"type":"error","message":"Reconnecting... 2/5 (stream disconnected before completion)"}',
      '{"type":"error","message":"Broken"}',
    );
    expect(reconnect?.chunks).toEqual([{ kind: "status", text: "Reconnecting... 2/5 (stream disconnected before completion)" }]);
    expect(reconnect?.final).toBeUndefined();
    expect(other?.chunks).toEqual([{ kind: "error", text: "Broken" }]);
  });

  it("passes unknown events and item types on as status with their name", () => {
    const [event, item, broken] = lines(
      '{"type":"future.event","x":1}',
      '{"type":"item.completed","item":{"id":"i9","type":"hologram"}}',
      '{"type":"item.completed","item":"broken"}',
    );
    expect(event?.chunks).toEqual([{ kind: "status", text: "Event \"future.event\"" }]);
    expect(item?.chunks).toEqual([]);
    expect(broken?.chunks).toEqual([{ kind: "status", text: "Event \"item.completed\"" }]);
  });

  it("passes non-JSON on as text and ignores empty lines", () => {
    const [empty, text, limit] = lines("   ", "Nur Text", "Claude AI usage limit reached");
    expect(empty?.chunks).toEqual([]);
    expect(text?.chunks).toEqual([{ kind: "text", text: "Nur Text" }]);
    expect(limit?.usageLimit).toBe(true);
  });
});

describe("Codex: time of the usage limit reset", () => {
  const now = new Date("2026-12-08T14:00:00Z");

  it("reads a time without a date as today (UTC)", () => {
    expect(parseCodexResetTime("You’ve hit your usage limit. Try again at 3:04 PM.", now)).toEqual(new Date("2026-12-08T15:04:00Z"));
    expect(parseCodexResetTime("limit, or try again at 12:30 AM.", new Date("2026-12-08T00:10:00Z"))).toEqual(new Date("2026-12-08T00:30:00Z"));
  });

  it("assumes the next day if the time is long past", () => {
    expect(parseCodexResetTime("Try again at 9:00 AM.", now)).toEqual(new Date("2026-12-09T09:00:00Z"));
    expect(parseCodexResetTime("Try again at 1:58 PM.", now)).toEqual(new Date("2026-12-08T13:58:00Z"));
  });

  it("reads a date with an ordinal suffix", () => {
    expect(parseCodexResetTime("You’ve hit your usage limit. Try again at Dec 9th, 2026 3:04 PM.", now)).toEqual(new Date("2026-12-09T15:04:00Z"));
    expect(parseCodexResetTime("Try again at Jan 1st, 2027 12:00 AM.", now)).toEqual(new Date("2027-01-01T00:00:00Z"));
    expect(parseCodexResetTime("Try again at Feb 22nd, 2027 11:59 PM.", now)).toEqual(new Date("2027-02-22T23:59:00Z"));
    expect(parseCodexResetTime("Try again at Mar 3rd, 2027 1:05 PM.", now)).toEqual(new Date("2027-03-03T13:05:00Z"));
  });

  it("returns nothing without a time", () => {
    expect(parseCodexResetTime("You’ve hit your usage limit. Try again later.", now)).toBeUndefined();
  });

  it("sets the time in the line for turn.failed", () => {
    const parser = createCodexParser();
    const line = parser.parseLine('{"type":"turn.failed","error":{"message":"You’ve hit your usage limit. Try again at Dec 9th, 2099 3:04 PM."}}');
    expect(line.usageLimit).toBe(true);
    expect(line.usageLimitResetsAt).toEqual(new Date("2099-12-09T15:04:00Z"));
    const later = parser.parseLine('{"type":"error","message":"You’ve hit your usage limit. Try again later."}');
    expect(later.usageLimit).toBe(true);
    expect(later.usageLimitResetsAt).toBeUndefined();
  });
});
