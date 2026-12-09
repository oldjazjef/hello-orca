import { describe, expect, it } from "vitest";
import { claudeArgv, mcpConfigText, toolGroupsOf, buildPrompt, customMcpServers } from "../src/job-plan.js";
import { claudeProjectDirName, claudeSessionCopyArgv, isSessionId, maskSecrets, UsageTally, verifyArgv } from "../src/harness-plan.js";
import { assignment } from "./fakes-job.js";

const HARNESS = { scratchpad: true, board: true, browser: true, mcpServers: [], env: [] };
const SESSION = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("Harness im Auftrag", () => {
  it("bietet nur die Werkzeuge der eingeschalteten Plugins an", () => {
    expect(toolGroupsOf(assignment({ harness: { ...HARNESS, scratchpad: false, board: false } }))).toEqual([]);
    expect(toolGroupsOf(assignment({ harness: HARNESS }))).toEqual(["scratchpad", "board"]);
    expect(mcpConfigText("/tmp/s.sock", ["board"])).toContain("board");
  });

  it("setzt --resume und --max-budget-usd aus dem Harness", () => {
    const argv = claudeArgv(assignment({ harness: { ...HARNESS, maxCostUsd: 2.5 } }), "/tmp/c.json", { resumeSessionId: SESSION });
    expect(argv).toContain("--resume");
    expect(argv[argv.indexOf("--resume") + 1]).toBe(SESSION);
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe("2.5");
    expect(claudeArgv(assignment({ harness: HARNESS }), "/tmp/c.json")).not.toContain("--resume");
  });

  it("ersetzt ${NAME} in eigenen MCP-Servern durch die Projektvariablen", () => {
    const job = assignment({
      harness: { ...HARNESS, env: [{ name: "TOKEN", value: "geheim-123", secret: true }], mcpServers: [{ name: "wiki", command: "npx", args: ["wiki", "--key=${TOKEN}"], env: { K: "${TOKEN}" } }] },
    });
    expect(customMcpServers(job)).toEqual([{ name: "wiki", command: "npx", args: ["wiki", "--key=geheim-123"], env: { K: "geheim-123" } }]);
    expect(claudeArgv(job, "/tmp/c.json").join(" ")).toContain("mcp__wiki");
  });

  it("nimmt das Projektgedächtnis in den Prompt auf", () => {
    expect(buildPrompt(assignment({ harness: { ...HARNESS, memory: "Wir nutzen pnpm." } }))).toContain("Wir nutzen pnpm.");
    expect(buildPrompt(assignment({ harness: HARNESS }))).not.toContain("Projektgedächtnis");
  });
});

describe("harness-plan", () => {
  it("baut den Prüfbefehl mit Zeitgrenze", () => {
    const argv = verifyArgv("pnpm test", 60);
    expect(argv.join(" ")).toContain("timeout");
    expect(argv).toContain("pnpm test");
  });

  it("kopiert nur gültige Sitzungen", () => {
    expect(isSessionId(SESSION)).toBe(true);
    expect(isSessionId("../etc/passwd")).toBe(false);
    expect(claudeProjectDirName("/work/a.b")).toBe("-work-a-b");
    expect(claudeSessionCopyArgv(SESSION, "/work/a").join(" ")).toContain(SESSION);
  });

  it("maskiert Geheimnisse, aber keine kurzen Werte", () => {
    expect(maskSecrets("key=geheim-123 ok", ["geheim-123"])).toBe("key=*** ok");
    expect(maskSecrets("ab ab", ["ab"])).toBe("ab ab");
  });

  it("summiert Verbrauch über mehrere Läufe und merkt die letzte Sitzung", () => {
    const tally = new UsageTally();
    expect(tally.facts()).toEqual({});
    tally.add({ usage: { costUsd: 0.5, inputTokens: 10, outputTokens: 5, cacheTokens: 1 }, sessionId: "s1" });
    tally.add({ usage: { costUsd: 0.25, inputTokens: 4, outputTokens: 2, cacheTokens: 0 }, sessionId: "s2" });
    expect(tally.facts()).toEqual({ usage: { costUsd: 0.75, inputTokens: 14, outputTokens: 7, cacheTokens: 1 }, sessionId: "s2" });
  });
});
