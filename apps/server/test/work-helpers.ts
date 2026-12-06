import { ChatMessage, ChatMessageListResponse, Project, ProjectTeam, Runner, RunnerListResponse, TeamTemplate } from "@orca/protocol";
import { z } from "zod";
import { expect } from "vitest";
import type { TestHostSocket } from "./host-client.js";
import type { TestServer } from "./helpers.js";

export type TeamBody = Record<string, unknown>;

/** Die ID aus einer Antwort (Body mit `id`). */
export function idOf(body: unknown): string {
  return z.object({ id: z.uuid() }).parse(body).id;
}

/** Ein Agent für Team-Bodies (Capability `claude` sofern nicht angegeben). */
export function agentBody(handle: string, capability = "claude", extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: `Agent ${handle}`, handle, rolePrompt: `Rolle von ${handle}`, capability, repositoryAliases: [], ...extra };
}

/** Ein Team-Body (Vorlage oder Projekt-Team). */
export function teamBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "Code",
    handle: "code",
    task: "Software bauen",
    goal: "Lauffähig",
    description: "Ein Team für Code",
    workingMode: "Klein anfangen",
    agents: [agentBody("code-reviewer")],
    ...overrides,
  };
}

export async function createTemplate(server: TestServer, cookie: string, workspaceId: string, body: TeamBody = teamBody()): Promise<TeamTemplate> {
  const res = await server.request("POST", `/api/workspaces/${workspaceId}/team-templates`, { body, cookie });
  expect(res.status).toBe(201);
  return TeamTemplate.parse(res.body);
}

/** Erstellt ein Projekt mit einem Repository `hello`. */
export async function createProject(server: TestServer, cookie: string, workspaceId: string, name = "Spiel"): Promise<string> {
  const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects`, { body: { name }, cookie });
  const project = Project.parse(res.body);
  await server.request("POST", `/api/workspaces/${workspaceId}/projects/${project.id}/repositories`, {
    body: { url: "https://github.com/octocat/Hello-World.git", alias: "hello", defaultBranch: "master" },
    cookie,
  });
  return project.id;
}

/** Kopiert eine Vorlage in das Projekt. */
export async function instantiate(server: TestServer, cookie: string, workspaceId: string, projectId: string, templateId: string, handle?: string): Promise<ProjectTeam> {
  const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/teams`, {
    body: handle === undefined ? { templateId } : { templateId, handle },
    cookie,
  });
  expect(res.status).toBe(201);
  return ProjectTeam.parse(res.body);
}

export async function postMessage(
  server: TestServer,
  cookie: string,
  workspaceId: string,
  projectId: string,
  body: string,
  threadId: string | null = null,
): Promise<ChatMessage> {
  const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { body: { body, threadId }, cookie });
  expect(res.status).toBe(201);
  return ChatMessage.parse(res.body);
}

export async function listMessages(server: TestServer, cookie: string, workspaceId: string, projectId: string, query = ""): Promise<ChatMessageListResponse> {
  const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages${query}`, { cookie });
  expect(res.status).toBe(200);
  return ChatMessageListResponse.parse(res.body);
}

export async function runnersOf(server: TestServer, cookie: string, workspaceId: string, projectId: string): Promise<Runner[]> {
  const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/runners`, { cookie });
  return RunnerListResponse.parse(res.body).runners;
}

/**
 * Startet einen Runner auf dem Host und meldet ihn über den Host-Socket als `running`. Liefert die Runner-ID.
 * Das Scheduling läuft dabei an (FR-JOB-03).
 */
export async function startRunningRunner(
  server: TestServer,
  cookie: string,
  workspaceId: string,
  projectId: string,
  hostId: string,
  socket: TestHostSocket,
): Promise<string> {
  const res = await server.request("POST", `/api/workspaces/${workspaceId}/projects/${projectId}/runners`, { body: { hostId }, cookie });
  expect(res.status).toBe(201);
  const runner = Runner.parse(res.body);
  await socket.waitFor("startRunner");
  socket.send({ type: "runnerStatus", runnerId: runner.id, state: "running" });
  await expect.poll(async () => (await runnersOf(server, cookie, workspaceId, projectId)).find((row) => row.id === runner.id)?.state, { timeout: 2000 }).toBe("running");
  return runner.id;
}
