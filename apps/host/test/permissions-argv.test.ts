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
  "mcp__orca__list_files",
  "mcp__orca__read_file",
  "mcp__orca__write_file",
  "mcp__orca__board_read",
  "mcp__orca__board_view",
  "mcp__orca__board_edit",
  "mcp__browser",
  "WebSearch",
  "WebFetch",
  "Agent",
  "TodoWrite",
];

function job(permissions: AgentPermissions, overrides: Partial<AssignJobMessage> = {}): AssignJobMessage {
  return assignment({ permissions, ...overrides });
}

/** Der Wert nach einem Flag; `undefined`, wenn das Flag fehlt. */
function valueAfter(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

/** Alle Werte nach einem variadischen Flag bis zum nächsten Flag oder `--`. */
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

describe("Claude: Flags je Berechtigungsmodus (FR-TEAM-02)", () => {
  it("read_only: nur Lesewerkzeuge und dontAsk, keine Schreib- oder Shell-Werkzeuge", () => {
    const argv = claudeArgv(job({ mode: "read_only", allowedCommands: [] }), MCP_CONFIG);
    expect(valueAfter(argv, "--tools")).toBe("Read,Glob,Grep,WebSearch,WebFetch,Agent,TodoWrite");
    expect(valueAfter(argv, "--tools")).not.toContain("Bash");
    expect(valueAfter(argv, "--permission-mode")).toBe("dontAsk");
    expect(argv).not.toContain("acceptEdits");
    expect(argv).not.toContain("--dangerously-skip-permissions");
    expect(valuesAfter(argv, "--allowedTools")).toEqual(ORCA_TOOLS);
  });

  it("edit: acceptEdits und die ganze Shell, ohne einzelne Befehlsfreigaben", () => {
    const argv = claudeArgv(job({ mode: "edit", allowedCommands: ["pnpm test"] }), MCP_CONFIG);
    expect(valueAfter(argv, "--permission-mode")).toBe("acceptEdits");
    expect(argv).not.toContain("--tools");
    expect(valuesAfter(argv, "--allowedTools")).toEqual([...ORCA_TOOLS, "Bash"]);
    expect(argv.at(-1)).toContain("Dazu die Shell (Bash)");
  });

  it("edit_and_run: acceptEdits und je freigegebenem Prefix eine Bash-Regel, hello-orca-Werkzeuge bleiben", () => {
    const argv = claudeArgv(job({ mode: "edit_and_run", allowedCommands: ["pnpm test", "npm run build"] }), MCP_CONFIG);
    expect(valueAfter(argv, "--permission-mode")).toBe("acceptEdits");
    expect(valuesAfter(argv, "--allowedTools")).toEqual([...ORCA_TOOLS, "Bash(pnpm test:*)", "Bash(npm run build:*)"]);
  });

  it("full: --dangerously-skip-permissions und kein --permission-mode", () => {
    const argv = claudeArgv(job({ mode: "full", allowedCommands: [] }), MCP_CONFIG);
    expect(argv).toContain("--dangerously-skip-permissions");
    expect(argv).not.toContain("--permission-mode");
    expect(valuesAfter(argv, "--allowedTools")).toEqual(ORCA_TOOLS);
  });

  it("setzt den Prompt als letztes Argument nach --, ohne Shell-String", () => {
    const argv = claudeArgv(job({ mode: "edit", allowedCommands: [] }), MCP_CONFIG);
    expect(argv[0]).toBe("claude");
    expect(argv.at(-2)).toBe("--");
    expect(argv.at(-1)).toContain("Team-Prompt");
    expect(argv).toContain("--strict-mcp-config");
  });
});

describe("Koordinator: alle Werkzeuge, aber nichts veröffentlichen", () => {
  const readOnly: AgentPermissions = { mode: "read_only", allowedCommands: [] };

  it("Claude: --dangerously-skip-permissions ohne --tools, Veröffentlichen per --disallowedTools verboten", () => {
    const argv = claudeArgv(job(readOnly, { coordinator: true }), MCP_CONFIG);
    expect(argv).toContain("--dangerously-skip-permissions");
    expect(argv).not.toContain("--tools");
    expect(argv).not.toContain("--permission-mode");
    expect(valuesAfter(argv, "--disallowedTools")).toEqual(["Bash(git push:*)", "Bash(gh pr create:*)", "Bash(gh pr merge:*)"]);
    expect(valuesAfter(argv, "--allowedTools")).toEqual(ORCA_TOOLS);
    expect(argv.at(-1)).toContain("alle Werkzeuge: Shell");
    expect(argv.at(-1)).toContain("keinen Commit und keinen Pull Request");
  });

  it("ein gewöhnlicher Job hat kein --disallowedTools", () => {
    expect(claudeArgv(job(readOnly), MCP_CONFIG)).not.toContain("--disallowedTools");
    expect(claudeArgv(job(readOnly), MCP_CONFIG).at(-1)).toContain("nur Lesezugriff");
  });

  it("Codex: ohne Sandbox wie full", () => {
    const argv = codexArgv(job(readOnly, { coordinator: true }), "Prompt", SOCKET);
    expect(argv).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(argv).not.toContain("--sandbox");
  });
});

describe("Codex: Flags je Berechtigungsmodus", () => {
  it("hat in jedem Modus die Websuche", () => {
    for (const mode of ["read_only", "edit", "full"] as const) {
      const argv = codexArgv(job({ mode, allowedCommands: [] }), "Prompt", SOCKET);
      expect(argv).toContain('web_search="live"');
      expect(argv.indexOf('web_search="live"')).toBeLessThan(argv.indexOf("--"));
    }
  });

  it("read_only: Sandbox read-only, keine Freigaben", () => {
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

  it("edit: workspace-write mit dem .git jedes Repositories als --add-dir", () => {
    const argv = codexArgv(job({ mode: "edit", allowedCommands: [] }), "Prompt", SOCKET);
    expect(valueAfter(argv, "--sandbox")).toBe("workspace-write");
    expect(argv).toContain("sandbox_workspace_write.network_access=true");
    expect(valueAfter(argv, "--add-dir")).toBe("/project/app/.git");
  });

  it("edit_and_run wird nicht unterstützt und wirft", () => {
    expect(() => codexArgv(job({ mode: "edit_and_run", allowedCommands: ["pnpm test"] }), "Prompt", SOCKET)).toThrow("nicht unterstützt");
  });

  it("full: --dangerously-bypass-approvals-and-sandbox und keine Sandbox", () => {
    const argv = codexArgv(job({ mode: "full", allowedCommands: [] }), "Prompt", SOCKET);
    expect(argv).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(argv).not.toContain("--sandbox");
  });

  it("registriert den hello-orca-MCP-Server per -c mit dem Socket des Jobs und gleicher Werkzeugzeit wie bei Claude", () => {
    const overrides = codexMcpOverrides(SOCKET);
    expect(overrides).toEqual([
      "-c",
      'mcp_servers.orca.command="node"',
      "-c",
      `mcp_servers.orca.args=["${ORCA_MCP_ENTRY}"]`,
      "-c",
      `mcp_servers.orca.env={ORCA_MCP_SOCKET="${SOCKET}",ORCA_MCP_FILES_DIR="/orca/files"}`,
      "-c",
      "mcp_servers.orca.tool_timeout_sec=3600",
      "-c",
      'mcp_servers.orca.default_tools_approval_mode="approve"',
    ]);
    const argv = codexArgv(job({ mode: "read_only", allowedCommands: [] }), "Prompt", SOCKET);
    expect(argv.join("\n")).toContain('mcp_servers.orca.env={ORCA_MCP_SOCKET="/orca/jobs/abc/agent.sock",ORCA_MCP_FILES_DIR="/orca/files",ORCA_MCP_GROUPS="scratchpad,board"}');
  });
});

describe("Eingebauter Browser für Codex", () => {
  it("registriert Playwright MCP per -c mit dem Ausgabeordner des Jobs und gibt seine Werkzeuge frei", () => {
    expect(codexBrowserOverrides(142)).toEqual([
      "-c",
      'mcp_servers.browser.command="playwright-mcp"',
      "-c",
      'mcp_servers.browser.args=["--headless", "--isolated", "--no-sandbox", "--executable-path", "/usr/local/bin/orca-headless-shell", "--output-dir", "/work/job-142/.browser"]',
      "-c",
      'mcp_servers.browser.default_tools_approval_mode="approve"',
    ]);
    expect(codexBrowserOverrides(142, "http://orca-proxy-r:3128")[3]).toContain('"--proxy-server", "http://orca-proxy-r:3128"]');
    const argv = codexArgv(job({ mode: "read_only", allowedCommands: [] }), "Prompt", SOCKET);
    expect(argv).toContain('mcp_servers.browser.command="playwright-mcp"');
    expect(argv.indexOf("--")).toBeGreaterThan(argv.indexOf('mcp_servers.browser.command="playwright-mcp"'));
  });
});

describe("Adapter-Auswahl nach Capability", () => {
  it("wählt Claude für claude und Codex für codex, sonst keinen Adapter", () => {
    expect(adapterFor("claude")).toBe(CLAUDE_ADAPTER);
    expect(adapterFor("codex")).toBe(CODEX_ADAPTER);
    expect(adapterFor("gpu")).toBeUndefined();
  });

  it("Claude setzt das Rundenlimit selbst durch, Codex nicht", () => {
    expect(CLAUDE_ADAPTER.enforcesTurnLimit).toBe(true);
    expect(CODEX_ADAPTER.enforcesTurnLimit).toBe(false);
  });

  it("baut den Start je Adapter aus Job und Pfaden; Codex bekommt keine Claude-Umgebung", () => {
    const paths = { mcpConfigPath: MCP_CONFIG, socketPath: SOCKET };
    const claude = CLAUDE_ADAPTER.launch(job({ mode: "edit", allowedCommands: [] }), paths);
    expect(claude.argv.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(claude.argv[4]).toBe("claude");
    expect(claude.env).toEqual({ MCP_TOOL_TIMEOUT: "3600000" });
    const codex = CODEX_ADAPTER.launch(job({ mode: "edit", allowedCommands: [] }), paths);
    expect(codex.argv[0]).toBe("codex");
    expect(codex.env).toEqual({ TZ: "UTC" });
  });
});

describe("Modell pro Agent", () => {
  const edit: AgentPermissions = { mode: "edit", allowedCommands: [] };

  it("ohne Modell gibt es kein --model: die CLI nimmt ihren Standard", () => {
    expect(claudeArgv(job(edit), MCP_CONFIG)).not.toContain("--model");
    expect(codexArgv(job(edit), "Prompt", SOCKET)).not.toContain("--model");
  });

  it("übergibt das Modell des Agents an Claude vor dem Prompt", () => {
    const argv = claudeArgv(job(edit, { model: "sonnet" }), MCP_CONFIG);
    expect(valueAfter(argv, "--model")).toBe("sonnet");
    expect(argv.indexOf("--model")).toBeLessThan(argv.indexOf("--"));
  });

  it("übergibt das Modell des Agents an Codex vor dem Prompt", () => {
    const argv = codexArgv(job(edit, { model: "gpt-6.2-sol" }), "Prompt", SOCKET);
    expect(valueAfter(argv, "--model")).toBe("gpt-6.2-sol");
    expect(argv.indexOf("--model")).toBeLessThan(argv.indexOf("--"));
  });
});
