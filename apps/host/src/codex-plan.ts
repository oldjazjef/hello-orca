import type { AssignJobMessage } from "@orca/protocol";
import {
  BROWSER_MCP_COMMAND,
  BROWSER_MCP_SERVER,
  browserMcpArgs,
  customMcpServers,
  harnessOf,
  toolGroupsOf,
  type ToolGroup,
  MCP_TOOL_TIMEOUT_MS,
  ORCA_MCP_ENTRY,
  ORCA_MCP_SERVER,
  PROJECT_ROOT,
  workingDirectory,
} from "./job-plan.js";
import { CONTAINER_FILES_DIR } from "./file-bridge.js";

// Argumente für `codex exec` (Codex CLI 0.174.0, geprüft mit `codex exec --help` und dem Probelauf in
// `apps/host/test/codex-plan.test.ts`). Wie bei Claude gibt es keinen Shell-String: jedes Element ist ein Argument.

/** Schalter der Codex-Sandbox für `codex exec --sandbox` (nur die Modi, die ohne Freigabe-Rückfrage laufen). */
export type CodexSandbox = "read-only" | "workspace-write";

/**
 * Sandbox und Freigaben je Modus:
 * - Koordinator: wie `full` (`--dangerously-bypass-approvals-and-sandbox`), damit er im isolierten Runner Befehle
 *   ausführen, Abhängigkeiten installieren und Screenshots machen kann. Er bleibt `read_only`: Orca committet nichts.
 * - `read_only`: Sandbox `read-only`, keine Schreibzugriffe.
 * - `edit`: Sandbox `workspace-write` (schreibt nur im Arbeitsverzeichnis und in `--add-dir`) mit Netzwerk, damit
 *   Befehle in der Sandbox Abhängigkeiten laden können.
 * - `edit_and_run`: von Codex nicht unterstützt (Codex kennt keine Befehlsprefixe je Lauf); der Host lehnt den Job ab,
 *   der Server verhindert die Einstellung für Codex-Agents.
 * - `full`: `--dangerously-bypass-approvals-and-sandbox`; nur in isolierten Runnern.
 */
export function codexPermissionArgs(job: AssignJobMessage): string[] {
  const { permissions } = job;
  if (job.coordinator === true) {
    return ["--dangerously-bypass-approvals-and-sandbox"];
  }
  switch (permissions.mode) {
    case "read_only":
      return ["--sandbox", "read-only"];
    case "edit":
      return ["--sandbox", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", ...gitDirectoryArgs(job)];
    case "edit_and_run":
      throw new Error("Der Modus «Dateien ändern und freigegebene Befehle ausführen» wird für Codex nicht unterstützt.");
    case "full":
      return ["--dangerously-bypass-approvals-and-sandbox"];
  }
}

/**
 * Websuche von Codex in jedem Modus (`web_search="live"`, Werte laut Codex CLI 0.174.0: disabled, cached, indexed, live).
 * Sie ändert nichts im Repository und entspricht WebSearch bei Claude.
 */
export const CODEX_WEB_SEARCH_ARGS: readonly string[] = ["-c", 'web_search="live"'];

/** `--add-dir` für das `.git` jedes Repositories, damit Commits im Worktree in der Sandbox möglich sind. */
export function gitDirectoryArgs(job: Pick<AssignJobMessage, "repositories">): string[] {
  return job.repositories.flatMap((repository) => ["--add-dir", `${PROJECT_ROOT}/${repository.alias}/.git`]);
}

/** Ein TOML-Wert für `codex -c key=value`: Zeichenketten als JSON-Zeichenkette (gültiges TOML für diese Eingaben). */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Überschreibungen (`-c`), mit denen Codex den hello-orca-MCP-Server startet: derselbe Server wie bei Claude, mit dem Socket des
 * Jobs in `ORCA_MCP_SOCKET` und dem Bereitstellungsordner der Ablage in `ORCA_MCP_FILES_DIR`. `tool_timeout_sec` gibt einer Frage an einen Menschen dieselbe Zeit wie bei Claude.
 * `default_tools_approval_mode="approve"` gibt die hello-orca-Werkzeuge frei: Mit `approval_policy="never"` lehnt Codex sonst
 * jeden Aufruf ab, weil er eine Freigabe bräuchte (geprüft mit Codex CLI 0.174.0; Werte auto, prompt, writes, approve).
 */
export function codexMcpOverrides(socketPath: string, groups?: readonly ToolGroup[]): string[] {
  const server = `mcp_servers.${ORCA_MCP_SERVER}`;
  return [
    "-c",
    `${server}.command=${tomlString("node")}`,
    "-c",
    `${server}.args=[${tomlString(ORCA_MCP_ENTRY)}]`,
    "-c",
    `${server}.env={ORCA_MCP_SOCKET=${tomlString(socketPath)},ORCA_MCP_FILES_DIR=${tomlString(CONTAINER_FILES_DIR)}${groups === undefined ? "" : `,ORCA_MCP_GROUPS=${tomlString(groups.join(","))}`}}`,
    "-c",
    `${server}.tool_timeout_sec=${String(Math.ceil(MCP_TOOL_TIMEOUT_MS / 1000))}`,
    "-c",
    `${server}.default_tools_approval_mode="approve"`,
  ];
}

/**
 * Überschreibungen (`-c`) für den eingebauten Browser (Playwright MCP, siehe `browserMcpArgs`). Wie beim hello-orca-Server sind
 * seine Werkzeuge ohne Rückfrage freigegeben.
 */
export function codexBrowserOverrides(jobNumber: number, proxyUrl?: string): string[] {
  const server = `mcp_servers.${BROWSER_MCP_SERVER}`;
  const args = browserMcpArgs(jobNumber, proxyUrl).map(tomlString).join(", ");
  return [
    "-c",
    `${server}.command=${tomlString(BROWSER_MCP_COMMAND)}`,
    "-c",
    `${server}.args=[${args}]`,
    "-c",
    `${server}.default_tools_approval_mode="approve"`,
  ];
}

/** Überschreibungen (`-c`) für die eigenen MCP-Server des Projekts (Plugin «Eigene MCP-Server»); ihre Werkzeuge sind freigegeben. */
export function codexCustomServerOverrides(job: Pick<AssignJobMessage, "harness">): string[] {
  return customMcpServers(job).flatMap((entry) => {
    const server = `mcp_servers.${entry.name}`;
    const env = Object.entries(entry.env)
      .map(([key, value]) => `${key}=${tomlString(value)}`)
      .join(",");
    return [
      "-c",
      `${server}.command=${tomlString(entry.command)}`,
      "-c",
      `${server}.args=[${entry.args.map(tomlString).join(", ")}]`,
      ...(env === "" ? [] : ["-c", `${server}.env={${env}}`]),
      "-c",
      `${server}.default_tools_approval_mode="approve"`,
    ];
  });
}

/** `--model <name>` für Codex, wenn der Agent ein Modell vorgibt; sonst nichts (Standardmodell der CLI). */
export function codexModelArgs(job: Pick<AssignJobMessage, "model">): string[] {
  return job.model === undefined ? [] : ["--model", job.model];
}

/**
 * Argumente für `codex exec`. `--json` liefert die Ereignisse als JSONL, `--cd` setzt das Arbeitsverzeichnis, die
 * Freigaben sind nie interaktiv (`approval_policy="never"`). Der Prompt steht nach `--`.
 */
export function codexArgv(job: AssignJobMessage, prompt: string, socketPath: string, proxyUrl?: string): string[] {
  return [
    "codex",
    "exec",
    "--json",
    "--cd",
    workingDirectory(job),
    ...codexModelArgs(job),
    ...codexPermissionArgs(job),
    ...CODEX_WEB_SEARCH_ARGS,
    "-c",
    `approval_policy=${tomlString("never")}`,
    ...codexMcpOverrides(socketPath, toolGroupsOf(job)),
    ...(harnessOf(job).browser ? codexBrowserOverrides(job.jobNumber, proxyUrl) : []),
    ...codexCustomServerOverrides(job),
    "--",
    prompt,
  ];
}
