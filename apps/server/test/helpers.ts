import type { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "@nestjs/common";
import { AcceptInvitationResponse, CreateInvitationResponse, type InvitationRole, SetupRequestInput, WorkspaceListResponse } from "@orca/protocol";
import postgres from "postgres";

export const databaseUrl = process.env["DATABASE_URL"];

export const validSetup: SetupRequestInput = {
  instanceName: "Test instance",
  adminEmail: "Admin@Example.com ",
  adminDisplayName: "Ada Admin",
  password: "a-long-password",
  publicUrl: "http://localhost:3000/",
  workspaceName: "First workspace",
};

export interface TestResponse {
  readonly status: number;
  readonly body: unknown;
  readonly setCookies: readonly string[];
  /** `name=value` of the first set cookie, ready for the `Cookie` header. */
  readonly cookie: string | undefined;
}

export interface TestServer {
  readonly baseUrl: string;
  /** The Nest app, for services a test drives directly (e.g. the scheduler's tick). */
  readonly app: NestExpressApplication;
  readonly sql: postgres.Sql;
  request(method: string, path: string, options?: { body?: unknown; cookie?: string; contentType?: string | null }): Promise<TestResponse>;
  truncate(): Promise<void>;
  close(): Promise<void>;
}

/** Starts the real app (including migrations) against `DATABASE_URL`. Env variables must be set beforehand. */
export async function startServer(): Promise<TestServer> {
  if (databaseUrl === undefined) {
    throw new Error("DATABASE_URL is missing");
  }
  Logger.overrideLogger(false);
  const { createApp } = await import("../src/app.js");
  const app: NestExpressApplication = await createApp();
  await app.listen(0);
  const baseUrl = await app.getUrl();
  const sql = postgres(databaseUrl, { max: 2 });
  await sql`TRUNCATE audit_log, project_repositories, knowledge_bases, projects, invitations, sessions, workspace_members, workspaces, users, instance_settings CASCADE`;
  return {
    baseUrl,
    app,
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
      // Background work of the previous test (scheduler, coordinator runs) may briefly hold locks; a deadlock on
      // truncating is then not a test failure but is retried.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await sql`TRUNCATE audit_log, project_repositories, knowledge_bases, projects, invitations, sessions, workspace_members, workspaces, users, instance_settings CASCADE`;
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

/** Runs the setup and returns the cookie and ID of the first workspace (admin is owner there). */
export async function setupAdmin(server: TestServer): Promise<{ cookie: string; workspaceId: string }> {
  const res = await server.request("POST", "/api/setup", { body: validSetup });
  if (res.status !== 201 || res.cookie === undefined) {
    throw new Error(`Setup failed: ${String(res.status)}`);
  }
  const list = await server.request("GET", "/api/workspaces", { cookie: res.cookie });
  const workspace = WorkspaceListResponse.parse(list.body).workspaces[0];
  if (workspace === undefined) {
    throw new Error("No workspace after the setup");
  }
  return { cookie: res.cookie, workspaceId: workspace.id };
}

/** Creates an invitation and returns the token (from the link) and ID. */
export async function createInvite(
  server: TestServer,
  cookie: string,
  workspaceId: string,
  body: Record<string, unknown> = {},
): Promise<{ token: string; id: string; link: string }> {
  const res = await server.request("POST", `/api/workspaces/${workspaceId}/invitations`, { body, cookie });
  if (res.status !== 201) {
    throw new Error(`Invitation failed: ${String(res.status)}`);
  }
  const parsed = CreateInvitationResponse.parse(res.body);
  const token = parsed.link.split("/invite/")[1];
  if (token === undefined) {
    throw new Error("Link without a token");
  }
  return { token, id: parsed.invitation.id, link: parsed.link };
}

/** Creates a new account with the role via an invitation and returns its cookie and user ID. */
export async function registerMember(
  server: TestServer,
  ownerCookie: string,
  workspaceId: string,
  role: InvitationRole,
  email: string,
): Promise<{ cookie: string; userId: string }> {
  const invite = await createInvite(server, ownerCookie, workspaceId, { role });
  const res = await server.request("POST", `/api/invitations/${invite.token}/accept`, {
    body: { email, displayName: email.split("@")[0], password: "a-long-password" },
  });
  if (res.status !== 200 || res.cookie === undefined) {
    throw new Error(`Joining failed: ${String(res.status)}`);
  }
  return { cookie: res.cookie, userId: AcceptInvitationResponse.parse(res.body).user.id };
}
