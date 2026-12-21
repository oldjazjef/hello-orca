import { describe, expect, it } from "vitest";
import { codexArgv } from "../src/codex-plan.js";
import { createCodexParser } from "../src/codex-stream.js";
import { CLAUDE_ADAPTER } from "../src/cli-adapter.js";
import { UsageTally } from "../src/harness-plan.js";
import { buildPrompt, claudeArgv, claudeEconomyArgs, claudeEconomyEnv } from "../src/job-plan.js";
import { parseStreamLine } from "../src/stream-json.js";
import { assignment } from "./fakes-job.js";

const HARNESS = { scratchpad: true, board: true, browser: true, mcpServers: [], env: [] };
const ECONOMY = { maxOutputChars: 12_000, compactAtTokens: 200_000, subagentModel: "sonnet" };
const PROMPT = { team: "Team prompt", agent: "Agent prompt", instruction: "Add a function", status: "Project state", handover: "Earlier run #141: failed" };
const COMPATIBLE = { kind: "anthropic_compatible" as const, baseUrl: "http://llm.test", apiKey: "key-123456" };
const PATHS = { mcpConfigPath: "/tmp/c.json", socketPath: "/tmp/s.sock" };

describe("effort", () => {
  it("is passed to both CLIs, but not to a compatible endpoint", () => {
    const job = assignment({ effort: "xhigh" });
    expect(claudeArgv(job, "/tmp/c.json").join(" ")).toContain("--effort xhigh");
    expect(codexArgv(job, "p", "/tmp/s.sock")).toContain('model_reasoning_effort="xhigh"');
    expect(claudeArgv(assignment(), "/tmp/c.json")).not.toContain("--effort");
    const compatible = assignment({ effort: "max", provider: COMPATIBLE });
    expect(claudeArgv(compatible, "/tmp/c.json")).not.toContain("--effort");
    expect(codexArgv({ ...compatible, provider: { ...COMPATIBLE, kind: "openai_compatible" } }, "p", "/tmp/s.sock").join(" ")).not.toContain("model_reasoning_effort");
  });
});

describe("token saver", () => {
  const job = assignment({ harness: { ...HARNESS, economy: ECONOMY } });

  it("sets Claude's environment", () => {
    expect(claudeEconomyEnv(job)).toEqual({ BASH_MAX_OUTPUT_LENGTH: "12000", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000", CLAUDE_CODE_SUBAGENT_MODEL: "sonnet" });
    expect(CLAUDE_ADAPTER.launch(job, PATHS).env).toMatchObject({ BASH_MAX_OUTPUT_LENGTH: "12000" });
    expect(claudeEconomyEnv(assignment())).toEqual({});
  });

  it("keeps the subagent model to Claude's own models and leaves Haiku agents alone", () => {
    expect(claudeEconomyEnv({ ...job, model: "claude-haiku-5-5" })).not.toHaveProperty("CLAUDE_CODE_SUBAGENT_MODEL");
    expect(claudeEconomyEnv({ ...job, provider: COMPATIBLE })).not.toHaveProperty("CLAUDE_CODE_SUBAGENT_MODEL");
    expect(claudeEconomyEnv({ ...job, provider: { ...COMPATIBLE, kind: "anthropic" } })).toHaveProperty("CLAUDE_CODE_SUBAGENT_MODEL", "sonnet");
  });

  it("raises Claude's inline ceiling through the setting only above the default", () => {
    expect(claudeEconomyArgs(job)).toEqual([]);
    const large = { ...job, harness: { ...HARNESS, economy: { ...ECONOMY, maxOutputChars: 150_000 } } };
    expect(claudeEconomyArgs(large)).toEqual(["--settings", '{"bashOutputMaxChars":128000}']);
  });

  it("sets Codex's limits, the output limit in tokens", () => {
    const argv = codexArgv(job, "p", "/tmp/s.sock");
    expect(argv).toContain("tool_output_token_limit=3000");
    expect(argv).toContain("model_auto_compact_token_limit=200000");
    expect(codexArgv(assignment(), "p", "/tmp/s.sock").join(" ")).not.toContain("tool_output_token_limit");
  });
});

describe("prompt of a continued job", () => {
  const job = assignment({
    prompt: PROMPT,
    harness: { ...HARNESS, resumeSameRole: true, memory: "We use pnpm." },
    knowledge: { proactivity: "hints", rules: [{ id: "K-1", title: "Tests first", body: "" }] },
  });

  it("is complete in a fresh session, with state and handover", () => {
    const prompt = buildPrompt(job);
    expect(prompt.indexOf("Team prompt")).toBeLessThan(prompt.indexOf("Project state"));
    expect(prompt.indexOf("Project state")).toBeLessThan(prompt.indexOf("Agent prompt"));
    expect(prompt.indexOf("Add a function")).toBeLessThan(prompt.indexOf("Earlier run #141"));
    expect(prompt).toContain("We use pnpm.");
    expect(prompt).toContain("mcp__orca__post_message");
  });

  it("is short when a session with the same role is resumed", () => {
    const prompt = buildPrompt(job, { resumed: true });
    for (const part of ["Add a function", "Project state", "This is job #142 now", "/work/job-142/app", '"orca/job-142"', "Orca-Job: #142", "still apply", "[K-1] Tests first"]) {
      expect(prompt).toContain(part);
    }
    for (const part of ["Team prompt", "Agent prompt", "Earlier run", "We use pnpm.", "mcp__orca__post_message"]) {
      expect(prompt).not.toContain(part);
    }
    expect(claudeArgv(job, "/tmp/c.json", { resumeSessionId: "s" }).at(-1)).toBe(prompt);
    expect(buildPrompt({ ...job, coordinator: true }, { resumed: true })).not.toContain("Orca-Job: #142");
  });

  it("is complete without the handover when another role resumes", () => {
    const prompt = buildPrompt({ ...job, harness: { ...HARNESS, resumeSameRole: false } }, { resumed: true });
    expect(prompt).toContain("Team prompt");
    expect(prompt).not.toContain("Earlier run");
  });
});

describe("measured usage", () => {
  const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 5 };
  const assistant = (parent: string | null) => JSON.stringify({ type: "assistant", parent_tool_use_id: parent, message: { usage, content: [] } });

  it("takes the conversation's size from the main conversation only", () => {
    expect(parseStreamLine(assistant(null)).contextTokens).toBe(315);
    expect(parseStreamLine(assistant("tool-1")).contextTokens).toBeUndefined();
  });

  it("reports the written part of Claude's cache tokens", () => {
    expect(parseStreamLine(JSON.stringify({ type: "result", usage })).usage).toMatchObject({ cacheTokens: 300, cacheWriteTokens: 100 });
  });

  it("splits Codex's input into new, written and read", () => {
    const line = JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 600, cache_write_input_tokens: 300, output_tokens: 10 } });
    expect(createCodexParser().parseLine(line).usage).toEqual({ inputTokens: 100, outputTokens: 10, cacheTokens: 900, cacheWriteTokens: 300 });
  });

  it("sums written tokens over repair rounds and keeps the latest conversation size", () => {
    const tally = new UsageTally();
    const run = { inputTokens: 1, outputTokens: 1, cacheTokens: 10 };
    tally.add({ usage: { ...run, cacheWriteTokens: 4 }, sessionId: "s", contextTokens: 500 });
    tally.add({ usage: run, sessionId: "s", contextTokens: 900 });
    expect(tally.facts().usage).toMatchObject({ cacheTokens: 20, cacheWriteTokens: 4, contextTokens: 900 });
  });
});
