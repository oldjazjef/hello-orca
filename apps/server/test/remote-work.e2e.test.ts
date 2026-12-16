import { AuditListResponse, Project, ProjectListResponse, REMOTE_WORK_DISABLED_CODE } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer, validSetup } from "./helpers.js";
import { createProject, postMessage } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Remote work per project (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId, "Mind World");
  });

  const projectPath = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;

  /** Signs the admin in a second time, as the mobile app does. */
  async function appSession(email = validSetup.adminEmail, password = validSetup.password): Promise<string> {
    const res = await server.request("POST", "/api/auth/login", { body: { email, password, client: "app" } });
    expect(res.status).toBe(200);
    if (res.cookie === undefined) {
      throw new Error("No cookie");
    }
    return res.cookie;
  }

  async function setRemoteWork(cookie: string, allowed: boolean): Promise<number> {
    const res = await server.request("PUT", `${projectPath()}/remote-work`, { body: { allowed }, cookie });
    return res.status;
  }

  it("is allowed by default and listed with the project", async () => {
    const list = ProjectListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects`, { cookie: owner })).body);
    expect(list.projects[0]?.remoteWorkAllowed).toBe(true);
    const app = await appSession();
    await postMessage(server, app, workspaceId, projectId, "Hello from the phone");
  });

  it("makes the project read-only for app sessions when turned off, but not for web sessions", async () => {
    const res = await server.request("PUT", `${projectPath()}/remote-work`, { body: { allowed: false }, cookie: owner });
    expect(res.status).toBe(200);
    expect(Project.parse(res.body).remoteWorkAllowed).toBe(false);

    const app = await appSession();
    // Reading still works.
    expect((await server.request("GET", projectPath(), { cookie: app })).status).toBe(200);
    expect((await server.request("GET", `${projectPath()}/messages`, { cookie: app })).status).toBe(200);
    // Writing is rejected with a recognisable code.
    const write = await server.request("POST", `${projectPath()}/messages`, { body: { body: "Hi", threadId: null }, cookie: app });
    expect(write.status).toBe(403);
    expect(write.body).toMatchObject({ code: REMOTE_WORK_DISABLED_CODE });
    // The app cannot turn remote work back on either.
    expect(await setRemoteWork(app, true)).toBe(403);
    // The web session keeps working.
    await postMessage(server, owner, workspaceId, projectId, "Hello from the desk");
    // Other projects of the workspace are not affected.
    const other = await createProject(server, owner, workspaceId, "Other");
    await postMessage(server, app, workspaceId, other, "Still fine here");

    expect(await setRemoteWork(owner, true)).toBe(200);
    await postMessage(server, app, workspaceId, projectId, "Back again");
  });

  it("may only be changed by owners and admins and is written to the audit log", async () => {
    const member = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    expect(await setRemoteWork(member.cookie, false)).toBe(403);
    expect(await setRemoteWork(owner, false)).toBe(200);
    const audit = AuditListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/audit`, { cookie: owner })).body);
    expect(audit.entries.map((entry) => entry.action)).toContain("project.remote_work_changed");
  });

  it("treats logins without a client as web sessions", async () => {
    expect(await setRemoteWork(owner, false)).toBe(200);
    const res = await server.request("POST", "/api/auth/login", { body: { email: validSetup.adminEmail, password: validSetup.password } });
    expect(res.cookie).toBeDefined();
    await postMessage(server, res.cookie ?? "", workspaceId, projectId, "Browser");
  });

  it("treats Dart HTTP clients as the app even without or against the declared client", async () => {
    expect(await setRemoteWork(owner, false)).toBe(200);
    for (const client of [undefined, "web"]) {
      const login = await fetch(`${server.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "Dart/3.10 (dart:io)" },
        body: JSON.stringify({ email: validSetup.adminEmail, password: validSetup.password, ...(client === undefined ? {} : { client }) }),
      });
      const cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
      const write = await server.request("POST", `${projectPath()}/messages`, { body: { body: "Hi", threadId: null }, cookie });
      expect(write.status).toBe(403);
    }
  });

  it("rejects unknown client kinds", async () => {
    const res = await server.request("POST", "/api/auth/login", { body: { email: validSetup.adminEmail, password: validSetup.password, client: "tv" } });
    expect(res.status).toBe(400);
  });
});
