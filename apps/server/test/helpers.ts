import type { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "@nestjs/common";
import { AcceptInvitationResponse, CreateInvitationResponse, type InvitationRole, SetupRequestInput, WorkspaceListResponse } from "@orca/protocol";
import postgres from "postgres";

export const databaseUrl = process.env["DATABASE_URL"];

export const validSetup: SetupRequestInput = {
  instanceName: "Test-Instanz",
  adminEmail: "Admin@Example.com ",
  adminDisplayName: "Ada Admin",
  password: "ein-langes-passwort",
  publicUrl: "http://localhost:3000/",
  workspaceName: "Erster Workspace",
};

export interface TestResponse {
  readonly status: number;
  readonly body: unknown;
  readonly setCookies: readonly string[];
  /** `name=wert` des ersten gesetzten Cookies, bereit für den `Cookie`-Header. */
  readonly cookie: string | undefined;
}

export interface TestServer {
  readonly baseUrl: string;
  readonly sql: postgres.Sql;
  request(method: string, path: string, options?: { body?: unknown; cookie?: string; contentType?: string | null }): Promise<TestResponse>;
  truncate(): Promise<void>;
  close(): Promise<void>;
}

/** Startet die echte App (inkl. Migrationen) gegen `DATABASE_URL`. Env-Variablen müssen vorher gesetzt sein. */
export async function startServer(): Promise<TestServer> {
  if (databaseUrl === undefined) {
    throw new Error("DATABASE_URL fehlt");
  }
  Logger.overrideLogger(false);
  const { createApp } = await import("../src/app.js");
  const app: NestExpressApplication = await createApp();
  await app.listen(0);
  const baseUrl = await app.getUrl();
  const sql = postgres(databaseUrl, { max: 2 });
  await sql`TRUNCATE audit_log, project_repositories, projects, invitations, sessions, workspace_members, workspaces, users, instance_settings CASCADE`;
  return {
    baseUrl,
    sql,
    async request(method, path, options = {}) {
      const headers: Record<string, string> = {};
      const contentType = options.contentType === undefined ? "application/json" : options.contentType;
      if (contentType !== null) {
        headers["content-type"] = contentType;
      }
      if (options.cookie !== undefined) {
        headers["cookie"] = options.cookie;
      }
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) }),
      });
      const text = await response.text();
      const setCookies = response.headers.getSetCookie();
      const body: unknown = text === "" ? undefined : JSON.parse(text);
      return {
        status: response.status,
        body,
        setCookies,
        cookie: setCookies[0]?.split(";")[0],
      };
    },
    async truncate() {
      // Hintergrundarbeit des vorigen Tests (Scheduler, Koordinator-Läufe) kann kurz Sperren halten; ein Deadlock beim
      // Leeren ist dann kein Fehler des Tests, sondern wird wiederholt.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await sql`TRUNCATE audit_log, project_repositories, projects, invitations, sessions, workspace_members, workspaces, users, instance_settings CASCADE`;
          return;
        } catch (error: unknown) {
          const deadlock = typeof error === "object" && error !== null && "code" in error && error.code === "40P01";
          if (!deadlock || attempt >= 5) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
        }
      }
    },
    async close() {
      await app.close();
      await sql.end({ timeout: 2 });
    },
  };
}

/** Führt das Setup aus und liefert Cookie und ID des ersten Workspace (Admin ist dort Owner). */
export async function setupAdmin(server: TestServer): Promise<{ cookie: string; workspaceId: string }> {
  const res = await server.request("POST", "/api/setup", { body: validSetup });
  if (res.status !== 201 || res.cookie === undefined) {
    throw new Error(`Setup fehlgeschlagen: ${String(res.status)}`);
  }
  const list = await server.request("GET", "/api/workspaces", { cookie: res.cookie });
  const workspace = WorkspaceListResponse.parse(list.body).workspaces[0];
  if (workspace === undefined) {
    throw new Error("Kein Workspace nach dem Setup");
  }
  return { cookie: res.cookie, workspaceId: workspace.id };
}

/** Erstellt eine Einladung und liefert Token (aus dem Link) und ID. */
export async function createInvite(
  server: TestServer,
  cookie: string,
  workspaceId: string,
  body: Record<string, unknown> = {},
): Promise<{ token: string; id: string; link: string }> {
  const res = await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body, cookie });
  if (res.status !== 201) {
    throw new Error(`Einladung fehlgeschlagen: ${String(res.status)}`);
  }
  const parsed = CreateInvitationResponse.parse(res.body);
  const token = parsed.link.split("/invite/")[1];
  if (token === undefined) {
    throw new Error("Link ohne Token");
  }
  return { token, id: parsed.invitation.id, link: parsed.link };
}

/** Legt per Einladung ein neues Konto mit der Rolle an und liefert dessen Cookie und Benutzer-ID. */
export async function registerMember(
  server: TestServer,
  ownerCookie: string,
  workspaceId: string,
  role: InvitationRole,
  email: string,
): Promise<{ cookie: string; userId: string }> {
  const invite = await createInvite(server, ownerCookie, workspaceId, { role });
  const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, {
    body: { email, displayName: email.split("@")[0], password: "ein-langes-passwort" },
  });
  if (res.status !== 200 || res.cookie === undefined) {
    throw new Error(`Beitritt fehlgeschlagen: ${String(res.status)}`);
  }
  return { cookie: res.cookie, userId: AcceptInvitationResponse.parse(res.body).user.id };
}
