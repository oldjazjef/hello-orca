import type { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "@nestjs/common";
import { SetupRequestInput } from "@orca/protocol";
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
  await sql`TRUNCATE sessions, workspace_members, workspaces, users, instance_settings CASCADE`;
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
      await sql`TRUNCATE sessions, workspace_members, workspaces, users, instance_settings CASCADE`;
    },
    async close() {
      await app.close();
      await sql.end({ timeout: 2 });
    },
  };
}
