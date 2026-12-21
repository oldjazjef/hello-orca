import { describe, expect, it } from "vitest";
import { claudeArgv, mcpConfigText, toolGroupsOf, buildPrompt, customMcpServers } from "../src/job-plan.js";
import { claudeProjectDirName, claudeSessionCopyArgv, codexSessionCheckArgv, detectVerifyCommand, isSessionId, maskSecrets, parseVerifyProbe, UsageTally, verifyArgv, verifyCommandLabel } from "../src/harness-plan.js";
import { codexArgv } from "../src/codex-plan.js";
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

  it("checks Codex sessions only for valid ids", () => {
    expect(codexSessionCheckArgv(SESSION).join(" ")).toContain(SESSION);
    expect(codexSessionCheckArgv("../x")).toEqual(["false"]);
  });

  it("puts the Codex resume subcommand after all exec options", () => {
    const argv = codexArgv(assignment(), "next", "/tmp/orca.sock", undefined, SESSION);
    const at = argv.indexOf("resume");
    expect(argv.slice(at, at + 2)).toEqual(["resume", SESSION]);
    expect(argv.indexOf("--cd")).toBeLessThan(at);
    expect(argv.slice(-2)).toEqual(["--", "next"]);
    expect(codexArgv(assignment(), "next", "/tmp/orca.sock")).not.toContain("resume");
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
    expect(tally.facts()).toEqual({ usage: { costUsd: 0.75, inputTokens: 14, outputTokens: 7, cacheTokens: 1, cacheWriteTokens: null, contextTokens: null }, sessionId: "s2" });
  });
});

describe("Detecting the checks of a repository", () => {
  const detect = (probe: string): string | undefined => {
    const command = detectVerifyCommand(parseVerifyProbe(probe));
    return command === undefined ? undefined : verifyCommandLabel(command);
  };

  it("runs type check, lint and tests from package.json (build only without them), installing first", () => {
    const scripts = JSON.stringify({ scripts: { build: "tsc", typecheck: "tsc --noEmit", lint: "eslint .", test: "vitest run" } });
    expect(detect(`file:package.json\nfile:package-lock.json\ntool:npm\n---package.json---\n${scripts}`)).toBe("npm ci && npm run typecheck && npm run lint && npm run test");
    expect(detect(`file:package.json\ntool:npm\ndir:node_modules\n---package.json---\n${JSON.stringify({ scripts: { build: "vite build" } })}`)).toBe("npm run build");
  });

  it("ignores npm's placeholder test and uses pnpm via Corepack if pnpm is missing", () => {
    const scripts = JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } });
    expect(detect(`file:package.json\ntool:npm\n---package.json---\n${scripts}`)).toBeUndefined();
    const pnpm = JSON.stringify({ scripts: { test: "vitest run" } });
    expect(detect(`file:package.json\nfile:pnpm-lock.yaml\ntool:corepack\n---package.json---\n${pnpm}`)).toBe("corepack pnpm install --frozen-lockfile && corepack pnpm run test");
  });

  it("uses only installed tools for other ecosystems and make as a fallback", () => {
    expect(detect("file:Cargo.toml\ntool:cargo\n")).toBe("cargo test --quiet");
    expect(detect("file:Cargo.toml\n")).toBeUndefined();
    expect(detect("file:go.mod\ntool:go\n")).toBe("go vet ./... && go test ./...");
    expect(detect("file:pyproject.toml\ntool:python3\ntool:pytest\n")).toBe("pytest -q");
    expect(detect("file:pubspec.yaml\ntool:flutter\n")).toBe("flutter analyze && flutter test");
    expect(detect("file:Makefile\ntool:make\nmake:build\nmake:test\n")).toBe("make test");
  });

  it("sets CI=1 so that test runners do not watch", () => {
    expect(detectVerifyCommand(parseVerifyProbe("file:go.mod\ntool:go\n"))).toMatch(/^export CI=1 /);
    expect(parseVerifyProbe("file:package.json\n---package.json---\n{broken").scripts.size).toBe(0);
  });
});
