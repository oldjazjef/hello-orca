import { describe, expect, it } from "vitest";
import type { AgentPermissions, AssignJobMessage } from "@orca/protocol";
import { codexArgv, codexBrowserOverrides, codexMcpOverrides } from "../src/codex-plan.js";
import { adapterFor, CLAUDE_ADAPTER, CODEX_ADAPTER } from "../src/cli-adapter.js";
import { claudeArgv, ORCA_MCP_ENTRY } from "../src/job-plan.js";
import { assignment } from "./fakes-job.js";

const MCP_CONFIG = "/orca/jobs/abc/mcp.json";
const SOCKET = "/orca/jobs/abc/agent.sock";
const ORCA_TOOLS = [
  "mcp__orca__post_message",
  "mcp__orca__post_image",
  "mcp__orca__ask_human",
  "mcp__orca__read_messages",
  "mcp__orca__request_job",
  "mcp__orca__propose_plan",
  "mcp__orca__retry_job",
  "mcp__orca__release_job",
  "mcp__orca__close_job",
  "mcp__orca__close_plan",
  "mcp__orca__merge_change_set",
  "mcp__orca__request_review",
  "mcp__orca__save_schedule",
  "mcp__orca__delete_schedule",
  "mcp__orca__continue_work",
  "mcp__orca__report_blocked",
  "mcp__orca__knowledge_search",
  "mcp__orca__knowledge_get",
  "mcp__orca__knowledge_related",
  "mcp__orca__knowledge_rules",
  "mcp__orca__knowledge_propose",
  "mcp__orca__knowledge_link",
  "mcp__orca__knowledge_documents",
  "mcp__orca__knowledge_document_read",
  "mcp__orca__knowledge_flag",
  "mcp__orca__knowledge_insights",
  "mcp__orca__list_files",
  "mcp__orca__read_file",
  "mcp__orca__write_file",
  "mcp__orca__delete_file",
  "mcp__orca__list_references",
  "mcp__orca__read_reference",
  "mcp__orca__record_reference",
  "mcp__orca__board_read",
  "mcp__orca__board_view",
  "mcp__orca__board_edit",
  "mcp__orca__board_create",
  "mcp__browser",
  "Read(//work/job-142/.browser/**)",
  "WebSearch",
  "WebFetch",
  "Agent",
  "TodoWrite",
];

function job(permissions: AgentPermissions, overrides: Partial<AssignJobMessage> = {}): AssignJobMessage {
  return assignment({ permissions, ...overrides });
}

/** The value after a flag; `undefined` if the flag is missing. */
function valueAfter(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

/** All values after a variadic flag up to the next flag or `--`. */
function valuesAfter(argv: readonly string[], flag: string): string[] {
  const start = argv.indexOf(flag);
  if (start === -1) {
    return [];
  }
  const values: string[] = [];
  for (const entry of argv.slice(start + 1)) {
    if (entry === "--" || entry.startsWith("--")) {
      break;
    }
    values.push(entry);
  }
  return values;
}

describe("Claude: flags per permission mode (FR-TEAM-02)", () => {
  it("read_only: only read tools and dontAsk, no write or shell tools", () => {
    const argv = claudeArgv(job({ mode: "read_only", allowedCommands: [] }), MCP_CONFIG);
    expect(valueAfter(argv, "--tools")).toBe("Read,Glob,Grep,WebSearch,WebFetch,Agent,TodoWrite");
    expect(valueAfter(argv, "--tools")).not.toContain("Bash");
    expect(valueAfter(argv, "--permission-mode")).toBe("dontAsk");
    expect(argv).not.toContain("acceptEdits");
    expect(argv).not.toContain("--dangerously-skip-permissions");
    expect(valuesAfter(argv, "--allowedTools")).toEqual(ORCA_TOOLS);
  });

  it("edit: acceptEdits and the whole shell, without individual command approvals", () => {
    const argv = claudeArgv(job({ mode: "edit", allowedCommands: ["pnpm test"] }), MCP_CONFIG);
    expect(valueAfter(argv, "--permission-mode")).toBe("acceptEdits");
    expect(argv).not.toContain("--tools");
    expect(valuesAfter(argv, "--allowedTools")).toEqual([...ORCA_TOOLS, "Bash"]);
    expect(argv.at(-1)).toContain("Also the shell (Bash)");
  });

  it("edit_and_run: acceptEdits and one Bash rule per approved prefix, hello-orca tools remain", () => {
    const argv = claudeArgv(job({ mode: "edit_and_run", allowedCommands: ["pnpm test", "npm run build"] }), MCP_CONFIG);
    expect(valueAfter(argv, "--permission-mode")).toBe("acceptEdits");
    expect(valuesAfter(argv, "--allowedTools")).toEqual([...ORCA_TOOLS, "Bash(pnpm test:*)", "Bash(npm run build:*)"]);
  });

  it("full: --dangerously-skip-permissions and no --permission-mode", () => {
    const argv = claudeArgv(job({ mode: "full", allowedCommands: [] }), MCP_CONFIG);
    expect(argv).toContain("--dangerously-skip-permissions");
    expect(argv).not.toContain("--permission-mode");
    expect(valuesAfter(argv, "--allowedTools")).toEqual(ORCA_TOOLS);
  });

  it("sets the prompt as the last argument after --, without a shell string", () => {
    const argv = claudeArgv(job({ mode: "edit", allowedCommands: [] }), MCP_CONFIG);
    expect(argv[0]).toBe("claude");
    expect(argv.at(-2)).toBe("--");
    expect(argv.at(-1)).toContain("Team prompt");
    expect(argv).toContain("--strict-mcp-config");
  });
});

describe("Coordinator: all tools, but publish nothing", () => {
  const readOnly: AgentPermissions = { mode: "read_only", allowedCommands: [] };

  it("Claude: --dangerously-skip-permissions without --tools, publishing forbidden via --disallowedTools", () => {
    const argv = claudeArgv(job(readOnly, { coordinator: true }), MCP_CONFIG);
    expect(argv).toContain("--dangerously-skip-permissions");
    expect(argv).not.toContain("--tools");
    expect(argv).not.toContain("--permission-mode");
    expect(valuesAfter(argv, "--disallowedTools")).toEqual(["Bash(git push:*)", "Bash(gh pr create:*)", "Bash(gh pr merge:*)"]);
    expect(valuesAfter(argv, "--allowedTools")).toEqual(ORCA_TOOLS);
    expect(argv.at(-1)).toContain("You are the coordinator.");
    expect(argv.at(-1)).toContain("no commit and no pull request");
  });

  it("an ordinary job has no --disallowedTools", () => {
    expect(claudeArgv(job(readOnly), MCP_CONFIG)).not.toContain("--disallowedTools");
    expect(claudeArgv(job(readOnly), MCP_CONFIG).at(-1)).toContain("read access only");
  });

  it("Codex: without sandbox like full", () => {
    const argv = codexArgv(job(readOnly, { coordinator: true }), "Prompt", SOCKET);
    expect(argv).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(argv).not.toContain("--sandbox");
  });
});

describe("Codex: flags per permission mode", () => {
  it("has web search in every mode", () => {
    for (const mode of ["read_only", "edit", "full"] as const) {
      const argv = codexArgv(job({ mode, allowedCommands: [] }), "Prompt", SOCKET);
      expect(argv).toContain('web_search="live"');
      expect(argv.indexOf('web_search="live"')).toBeLessThan(argv.indexOf("--"));
    }
  });

  it("read_only: sandbox read-only, no approvals", () => {
    const argv = codexArgv(job({ mode: "read_only", allowedCommands: [] }), "Prompt", SOCKET);
    expect(argv.slice(0, 2)).toEqual(["codex", "exec"]);
    expect(valueAfter(argv, "--sandbox")).toBe("read-only");
    expect(argv).toContain("--json");
    expect(valueAfter(argv, "--cd")).toBe("/work/job-142/app");
    expect(argv).toContain('approval_policy="never"');
    expect(argv).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(argv.at(-2)).toBe("--");
    expect(argv.at(-1)).toBe("Prompt");
  });

  it("edit: workspace-write with each repository's .git as --add-dir", () => {
    const argv = codexArgv(job({ mode: "edit", allowedCommands: [] }), "Prompt", SOCKET);
    expect(valueAfter(argv, "--sandbox")).toBe("workspace-write");
    expect(argv).toContain("sandbox_workspace_write.network_access=true");
    expect(valueAfter(argv, "--add-dir")).toBe("/project/app/.git");
  });

  it("edit_and_run is not supported and throws", () => {
    expect(() => codexArgv(job({ mode: "edit_and_run", allowedCommands: ["pnpm test"] }), "Prompt", SOCKET)).toThrow("not supported");
  });

  it("full: --dangerously-bypass-approvals-and-sandbox and no sandbox", () => {
    const argv = codexArgv(job({ mode: "full", allowedCommands: [] }), "Prompt", SOCKET);
    expect(argv).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(argv).not.toContain("--sandbox");
  });

  it("registers the hello-orca MCP server via -c with the job's socket and the same tool time as with Claude", () => {
    const overrides = codexMcpOverrides(SOCKET);
    expect(overrides).toEqual([
      "-c",
      'mcp_servers.orca.command="node"',
      "-c",
      `mcp_servers.orca.args=["${ORCA_MCP_ENTRY}"]`,
      "-c",
      `mcp_servers.orca.env={ORCA_MCP_SOCKET="${SOCKET}",ORCA_MCP_FILES_DIR="/orca/files"}`,
      "-c",
      "mcp_servers.orca.tool_timeout_sec=86400",
      "-c",
      'mcp_servers.orca.default_tools_approval_mode="approve"',
    ]);
    const argv = codexArgv(job({ mode: "read_only", allowedCommands: [] }), "Prompt", SOCKET);
    expect(argv.join("\n")).toContain('mcp_servers.orca.env={ORCA_MCP_SOCKET="/orca/jobs/abc/agent.sock",ORCA_MCP_FILES_DIR="/orca/files",ORCA_MCP_GROUPS="scratchpad,board",ORCA_MCP_JOB="');
  });
});

describe("Built-in browser for Codex", () => {
  it("registers Playwright MCP via -c with the job's output folder and approves its tools", () => {
    expect(codexBrowserOverrides(142)).toEqual([
      "-c",
      'mcp_servers.browser.command="playwright-mcp"',
      "-c",
      'mcp_servers.browser.args=["--headless", "--isolated", "--no-sandbox", "--executable-path", "/usr/local/bin/orca-headless-shell", "--output-dir", "/work/job-142/.browser"]',
      "-c",
      "mcp_servers.browser.tool_timeout_sec=300",
      "-c",
      'mcp_servers.browser.default_tools_approval_mode="approve"',
    ]);
    expect(codexBrowserOverrides(142, "http://orca-proxy-r:3128")[3]).toContain('"--proxy-server", "http://orca-proxy-r:3128", "--proxy-bypass", "localhost,127.0.0.1,[::1]"]');
    const argv = codexArgv(job({ mode: "read_only", allowedCommands: [] }), "Prompt", SOCKET);
    expect(argv).toContain('mcp_servers.browser.command="playwright-mcp"');
    expect(argv.indexOf("--")).toBeGreaterThan(argv.indexOf('mcp_servers.browser.command="playwright-mcp"'));
  });
});

describe("Adapter selection by capability", () => {
  it("chooses Claude for claude and Codex for codex, otherwise no adapter", () => {
    expect(adapterFor("claude")).toBe(CLAUDE_ADAPTER);
    expect(adapterFor("codex")).toBe(CODEX_ADAPTER);
    expect(adapterFor("gpu")).toBeUndefined();
  });

  it("Claude sets the round limit itself, Codex does not", () => {
    expect(CLAUDE_ADAPTER.enforcesTurnLimit).toBe(true);
    expect(CODEX_ADAPTER.enforcesTurnLimit).toBe(false);
  });

  it("builds the start per adapter from job and paths; Codex gets no Claude environment", () => {
    const paths = { mcpConfigPath: MCP_CONFIG, socketPath: SOCKET };
    const claude = CLAUDE_ADAPTER.launch(job({ mode: "edit", allowedCommands: [] }), paths);
    expect(claude.argv.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(claude.argv[4]).toBe("claude");
    expect(claude.env).toEqual({ MCP_TOOL_TIMEOUT: "86400000", CLAUDE_CODE_MCP_STARTUP_WAIT_MS: "30000" });
    const codex = CODEX_ADAPTER.launch(job({ mode: "edit", allowedCommands: [] }), paths);
    expect(codex.argv[0]).toBe("codex");
    expect(codex.env).toEqual({ TZ: "UTC" });
  });
});

describe("Model per agent", () => {
  const edit: AgentPermissions = { mode: "edit", allowedCommands: [] };

  it("without a model there is no --model: the CLI takes its default", () => {
    expect(claudeArgv(job(edit), MCP_CONFIG)).not.toContain("--model");
    expect(codexArgv(job(edit), "Prompt", SOCKET)).not.toContain("--model");
  });

  it("passes the agent's model to Claude before the prompt", () => {
    const argv = claudeArgv(job(edit, { model: "sonnet" }), MCP_CONFIG);
    expect(valueAfter(argv, "--model")).toBe("sonnet");
    expect(argv.indexOf("--model")).toBeLessThan(argv.indexOf("--"));
  });

  it("passes the model of the agent to Codex before the prompt", () => {
    const argv = codexArgv(job(edit, { model: "gpt-6.2-sol" }), "Prompt", SOCKET);
    expect(valueAfter(argv, "--model")).toBe("gpt-6.2-sol");
    expect(argv.indexOf("--model")).toBeLessThan(argv.indexOf("--"));
  });
});
