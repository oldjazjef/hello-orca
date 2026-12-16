import { describe, expect, it } from "vitest";
import { isUsageLimitText, LineSplitter, parseStreamLine, summarizeToolInput } from "../src/stream-json.js";

describe("parseStreamLine", () => {
  it("translates session start, text and tool call", () => {
    expect(parseStreamLine('{"type":"system","subtype":"init","session_id":"s1"}').chunks).toEqual([{ kind: "status", text: "Session started." }]);
    expect(
      parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"I am checking the file."},{"type":"tool_use","name":"Read","input":{"file_path":"a.ts"}}]}}').chunks,
    ).toEqual([
      { kind: "text", text: "I am checking the file." },
      { kind: "tool", text: 'Read {"file_path":"a.ts"}' },
    ]);
  });

  it("reports completion as result and status; errors as an error chunk", () => {
    const ok = parseStreamLine('{"type":"result","subtype":"success","is_error":false,"result":"Done.","num_turns":3}');
    expect(ok.final).toEqual({ isError: false, subtype: "success", text: "Done.", numTurns: 3 });
    expect(ok.chunks).toEqual([{ kind: "status", text: "Run finished." }]);
    const bad = parseStreamLine('{"type":"result","subtype":"error_max_turns","is_error":true,"result":""}');
    expect(bad.final?.isError).toBe(true);
    expect(bad.final?.subtype).toBe("error_max_turns");
    expect(bad.chunks[0]?.kind).toBe("error");
  });

  it("tolerates unknown events and non-JSON without throwing", () => {
    expect(parseStreamLine('{"type":"rate_limit_event","x":1}').chunks).toEqual([{ kind: "status", text: "Event \"rate_limit_event\"" }]);
    expect(parseStreamLine("42").chunks).toEqual([{ kind: "status", text: "Unknown event" }]);
    expect(parseStreamLine("Warning: something").chunks).toEqual([{ kind: "text", text: "Warning: something" }]);
    expect(parseStreamLine("   ")).toEqual({ chunks: [], final: undefined, usageLimit: false });
  });

  it("does not silently ignore error fields of unknown shape but reports them", () => {
    const line = parseStreamLine('{"type":"assistant","message":{"content":[],"error":"authentication_failed"}}');
    expect(line.chunks).toEqual([{ kind: "error", text: "CLI error: authentication_failed" }]);
    expect(line.usageLimit).toBe(false);
  });
});

describe("Usage limit (FR-RUN-09)", () => {
  it("detects the message in error results and in non-JSON lines", () => {
    const result = parseStreamLine('{"type":"result","subtype":"error","is_error":true,"result":"Claude AI usage limit reached|1767000000"}');
    expect(result.usageLimit).toBe(true);
    expect(result.chunks[0]).toEqual({ kind: "error", text: "Usage limit reached: Claude AI usage limit reached|1767000000" });
    expect(parseStreamLine("Usage limit reached").usageLimit).toBe(true);
  });

  it("does not trigger if the assistant's text merely talks about the limit", () => {
    const line = parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"The usage limit is a topic."}]}}');
    expect(line.usageLimit).toBe(false);
    expect(isUsageLimitText("no limit here")).toBe(false);
  });
});

describe("Helper functions", () => {
  it("shortens long tool inputs and omits empty ones", () => {
    expect(summarizeToolInput(undefined)).toBe("");
    expect(summarizeToolInput({})).toBe("");
    expect(summarizeToolInput({ text: "x".repeat(400) }).endsWith(" …")).toBe(true);
  });

  it("splits pieces of text into lines and keeps the rest until the end", () => {
    const splitter = new LineSplitter();
    expect(splitter.push("one\ntw")).toEqual(["one"]);
    expect(splitter.push("o\r\nthree")).toEqual(["two\r"]);
    expect(splitter.flush()).toEqual(["three"]);
    expect(splitter.flush()).toEqual([]);
  });
});

describe("Claude usage limit: rate_limit_event and error kind", () => {
  const event = (info: string): string => `{"type":"rate_limit_event","rate_limit_info":${info},"uuid":"u","session_id":"s"}`;

  it("detects a rejected limit including the reset time", () => {
    const line = parseStreamLine(event('{"status":"rejected","resetsAt":1767000000,"rateLimitType":"five_hour"}'));
    expect(line.usageLimit).toBe(true);
    expect(line.usageLimitResetsAt).toEqual(new Date(1767000000 * 1000));
    expect(line.chunks).toEqual([{ kind: "error", text: "Usage limit reached (five_hour), reset 2025-12-29T09:20:00.000Z" }]);
  });

  it("reports a rejected limit even without a time", () => {
    const line = parseStreamLine(event('{"status":"rejected"}'));
    expect(line.usageLimit).toBe(true);
    expect(line.usageLimitResetsAt).toBeUndefined();
  });

  it("produces neither limit nor entry for allowed events", () => {
    for (const status of ["allowed", "allowed_warning"]) {
      const line = parseStreamLine(event(`{"status":"${status}","resetsAt":1767000000}`));
      expect(line.usageLimit).toBe(false);
      expect(line.chunks).toEqual([]);
    }
  });

  it("does not count a rejected limit if extra usage covers it", () => {
    const line = parseStreamLine(event('{"status":"rejected","overageStatus":"allowed"}'));
    expect(line.usageLimit).toBe(false);
    expect(line.chunks).toEqual([]);
  });

  it("evaluates the error kind at event level as a limit only together with the text", () => {
    const limit = parseStreamLine(
      '{"type":"assistant","message":{"content":[{"type":"text","text":"You\u2019ve hit your limit · resets 3pm (UTC)"}]},"error":"rate_limit"}',
    );
    expect(limit.usageLimit).toBe(true);
    const transient = parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"Please wait."}]},"error":"rate_limit"}');
    expect(transient.usageLimit).toBe(false);
    expect(transient.chunks).toContainEqual({ kind: "error", text: "CLI error: rate_limit" });
  });

  it("detects the new text patterns", () => {
    expect(isUsageLimitText("You've hit your usage limit")).toBe(true);
    expect(isUsageLimitText("You’ve reached your weekly limit")).toBe(true);
    expect(isUsageLimitText("All fine")).toBe(false);
  });
});
