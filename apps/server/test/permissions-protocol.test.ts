import { AgentInput, AgentPermissions, AssignJobMessage, DEFAULT_AGENT_PERMISSIONS, PermissionMode, ServerToHostMessage, TeamInput } from "@orca/protocol";
import { describe, expect, it } from "vitest";

const BASE_AGENT = { name: "Coder", handle: "coder", capability: "claude" };
const BASE_TEAM = { name: "Code", handle: "code", agents: [BASE_AGENT] };

describe("Berechtigungen je Agent (FR-TEAM-02, Schritt 7a)", () => {
  it("kennt genau die vier Modi", () => {
    expect(PermissionMode.options).toEqual(["read_only", "edit", "edit_and_run", "full"]);
  });

  it("gibt Agents ohne Angabe den Modus edit ohne Befehle", () => {
    expect(AgentInput.parse(BASE_AGENT).permissions).toEqual({ mode: "edit", allowedCommands: [] });
    expect(DEFAULT_AGENT_PERMISSIONS).toEqual({ mode: "edit", allowedCommands: [] });
  });

  it("nimmt freigegebene Befehle an und trimmt sie", () => {
    const parsed = AgentPermissions.parse({ mode: "edit_and_run", allowedCommands: ["  pnpm test ", "npm run build"] });
    expect(parsed.allowedCommands).toEqual(["pnpm test", "npm run build"]);
  });

  it("lehnt Befehle mit Zeilenumbruch, Shell-Operatoren oder über 200 Zeichen ab", () => {
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: ["pnpm test\nrm -rf /"] }).success).toBe(false);
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: ["pnpm test; rm -rf /"] }).success).toBe(false);
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: ["pnpm $HOME"] }).success).toBe(false);
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: ["a".repeat(201)] }).success).toBe(false);
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: ["   "] }).success).toBe(false);
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: ["a".repeat(200)] }).success).toBe(true);
  });

  it("begrenzt die Anzahl freigegebener Befehle auf 50", () => {
    const fifty = Array.from({ length: 50 }, (_, index) => `tool${String(index)}`);
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: fifty }).success).toBe(true);
    expect(AgentPermissions.safeParse({ mode: "edit_and_run", allowedCommands: [...fifty, "eins-zu-viel"] }).success).toBe(false);
  });

  it("lehnt unbekannte Modi ab", () => {
    expect(AgentPermissions.safeParse({ mode: "root", allowedCommands: [] }).success).toBe(false);
  });

  it("verbietet edit_and_run für Codex-Agents im Team mit einem klaren Hinweis", () => {
    const codex = { ...BASE_AGENT, capability: "codex", permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } };
    const result = TeamInput.safeParse({ ...BASE_TEAM, agents: [codex] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message).join(" ")).toContain("für Codex-Agents noch nicht verfügbar");
    }
    expect(TeamInput.safeParse({ ...BASE_TEAM, agents: [{ ...codex, permissions: { mode: "edit", allowedCommands: [] } }] }).success).toBe(true);
  });
});

describe("assignJob mit Capability und Berechtigungen (Protokoll Version 5)", () => {
  const assign = {
    type: "assignJob",
    jobId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d",
    jobNumber: 3,
    projectId: "7d2b9c2a-0b20-4e75-8b8f-3f4a5b6c7d8e",
    runnerId: "11111111-2222-4333-8444-555555555555",
    branch: "orca/job-3",
    repositories: [],
    prompt: { team: "", agent: "", instruction: "x" },
    limits: { timeoutMs: 60_000, maxTurns: 10 },
    commitTrailer: "Orca-Job: #3",
  };

  it("verlangt capability und permissions", () => {
    expect(AssignJobMessage.safeParse(assign).success).toBe(false);
    const parsed = AssignJobMessage.parse({ ...assign, capability: "codex", permissions: { mode: "read_only", allowedCommands: [] } });
    expect(parsed.capability).toBe("codex");
    expect(parsed.permissions.mode).toBe("read_only");
  });

  it("gehört in den Server-zu-Host-Strom", () => {
    const message = ServerToHostMessage.parse({ ...assign, capability: "claude", permissions: { mode: "full", allowedCommands: [] } });
    expect(message.type).toBe("assignJob");
  });
});
