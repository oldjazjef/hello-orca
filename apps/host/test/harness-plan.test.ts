import { describe, expect, it } from "vitest";
import { claudeArgv, mcpConfigText, toolGroupsOf, buildPrompt, customMcpServers } from "../src/job-plan.js";
import { claudeProjectDirName, claudeSessionCopyArgv, isSessionId, maskSecrets, UsageTally, verifyArgv } from "../src/harness-plan.js";
import { assignment } from "./fakes-job.js";

const HARNESS = { scratchpad: true, board: true, browser: true, mcpServers: [], env: [] };
const SESSION = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("Harness in the task", () => {
  it("offers only the tools of the enabled plugins", () => {
    expect(toolGroupsOf(assignment({ harness: { ...HARNESS, scratchpad: false, board: false } }))).toEqual([]);
    expect(toolGroupsOf(assignment({ harness: HARNESS }))).toEqual(["scratchpad", "board"]);
    expect(mcpConfigText("/tmp/s.sock", ["board"])).toContain("board");
  });

  it("sets --resume and --max-budget-usd from the harness", () => {
    const argv = claudeArgv(assignment({ harness: { ...HARNESS, maxCostUsd: 2.5 } }), "/tmp/c.json", { resumeSessionId: SESSION });
    expect(argv).toContain("--resume");
    expect(argv[argv.indexOf("--resume") + 1]).toBe(SESSION);
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe("2.5");
    expect(claudeArgv(assignment({ harness: HARNESS }), "/tmp/c.json")).not.toContain("--resume");
  });

  it("replaces ${NAME} in custom MCP servers with the project variables", () => {
    const job = assignment({
      harness: { ...HARNESS, env: [{ name: "TOKEN", value: "secret-123", secret: true }], mcpServers: [{ name: "wiki", command: "npx", args: ["wiki", "--key=${TOKEN}"], env: { K: "${TOKEN}" } }] },
    });
    expect(customMcpServers(job)).toEqual([{ name: "wiki", command: "npx", args: ["wiki", "--key=secret-123"], env: { K: "secret-123" } }]);
    expect(claudeArgv(job, "/tmp/c.json").join(" ")).toContain("mcp__wiki");
  });

  it("includes the project memory in the prompt", () => {
    expect(buildPrompt(assignment({ harness: { ...HARNESS, memory: "We use pnpm." } }))).toContain("We use pnpm.");
    expect(buildPrompt(assignment({ harness: HARNESS }))).not.toContain("Project memory");
  });
});

describe("harness-plan", () => {
  it("builds the verify command with a time limit", () => {
    const argv = verifyArgv("pnpm test", 60);
    expect(argv.join(" ")).toContain("timeout");
    expect(argv).toContain("pnpm test");
  });

  it("copies only valid sessions", () => {
    expect(isSessionId(SESSION)).toBe(true);
    expect(isSessionId("../etc/passwd")).toBe(false);
    expect(claudeProjectDirName("/work/a.b")).toBe("-work-a-b");
    expect(claudeSessionCopyArgv(SESSION, "/work/a").join(" ")).toContain(SESSION);
  });

  it("masks secrets, but not short values", () => {
    expect(maskSecrets("key=secret-123 ok", ["secret-123"])).toBe("key=*** ok");
    expect(maskSecrets("ab ab", ["ab"])).toBe("ab ab");
  });

  it("sums up consumption over several runs and remembers the last session", () => {
    const tally = new UsageTally();
    expect(tally.facts()).toEqual({});
    tally.add({ usage: { costUsd: 0.5, inputTokens: 10, outputTokens: 5, cacheTokens: 1 }, sessionId: "s1" });
    tally.add({ usage: { costUsd: 0.25, inputTokens: 4, outputTokens: 2, cacheTokens: 0 }, sessionId: "s2" });
    expect(tally.facts()).toEqual({ usage: { costUsd: 0.75, inputTokens: 14, outputTokens: 7, cacheTokens: 1 }, sessionId: "s2" });
  });
});
