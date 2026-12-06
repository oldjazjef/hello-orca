import { type AssignJobMessage, Job } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectHost, enrollHost, TestHostSocket, type EnrolledHost } from "./host-client.js";
import { databaseUrl, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, postMessage, startRunningRunner, teamBody } from "./work-helpers.js";

// Kurzes Prüfintervall und keine Nachfrist; das Zeitlimit selbst bleibt beim Protokoll-Minimum (eine Stunde Standard).
process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
process.env["ORCA_JOB_WATCHDOG_INTERVAL_MS"] = "50";
process.env["ORCA_JOB_WATCHDOG_GRACE_MS"] = "0";
process.env["ORCA_JOB_MAX_TURNS"] = "7";

describe.skipIf(databaseUrl === undefined)("Zeit- und Rundenlimit (FR-JOB-09, mit Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let host: EnrolledHost;
  let socket: TestHostSocket | undefined;

  /** Der Test-Host der laufenden Testfälle; ohne Verbindung ist ein Fehler im Aufbau passiert. */
  function current(): TestHostSocket {
    if (socket === undefined) {
      throw new Error("Kein Test-Host verbunden.");
    }
    return socket;
  }

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    socket?.close();
    await server.close();
  });

  beforeEach(async () => {
    socket?.close();
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("code-reviewer")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
    host = await enrollHost(server, owner, workspaceId, "Laptop");
    const connected = await connectHost(server, host);
    socket = connected;
    await startRunningRunner(server, owner, workspaceId, projectId, host.hostId, connected);
  });

  it("schickt die Limits des Servers an den Host (Rundenlimit aus der Konfiguration)", async () => {
    await postMessage(server, owner, workspaceId, projectId, "@code-reviewer Limits");
    const assigned: AssignJobMessage = await current().waitFor("assignJob");
    expect(assigned.limits).toEqual({ timeoutMs: 3_600_000, maxTurns: 7 });
  });

  it("markiert einen Job ohne Ergebnis nach dem Zeitlimit als fehlgeschlagen und stoppt ihn auf dem Host", async () => {
    const message = await postMessage(server, owner, workspaceId, projectId, "@code-reviewer hängt");
    const assigned = await current().waitFor("assignJob");
    current().send({ type: "jobStatus", jobId: assigned.jobId, status: "running" });
    await expect.poll(async () => (await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner })).status, { timeout: 2000 }).toBe(200);

    // Der Zeitpunkt der Zuweisung liegt weit in der Vergangenheit: das Limit ist überschritten.
    await server.sql`UPDATE jobs SET assigned_at = now() - interval '2 hours' WHERE id = ${assigned.jobId}`;

    await expect
      .poll(
        async () => {
          const res = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner });
          return Job.parse(res.body).status;
        },
        { timeout: 3000 },
      )
      .toBe("failed");
    const failed = Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${assigned.jobId}`, { cookie: owner })).body);
    expect(failed.error).toBe("Zeitlimit von 3600 Sekunden überschritten; der Host hat kein Ergebnis gemeldet.");
    const cancel = await current().waitFor("cancelJob");
    expect(cancel).toMatchObject({ type: "cancelJob", jobId: assigned.jobId });
    const thread = await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/messages?threadId=${message.id}`, { cookie: owner });
    expect(JSON.stringify(thread.body)).toContain("Zeitlimit von 3600 Sekunden überschritten");
  });

  it("lässt einen Job ohne abgelaufene Zeit und einen Job mit Ergebnis unberührt", async () => {
    await postMessage(server, owner, workspaceId, projectId, "@code-reviewer läuft");
    const running = await current().waitFor("assignJob");
    current().send({ type: "jobStatus", jobId: running.jobId, status: "running" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const stillRunning = Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${running.jobId}`, { cookie: owner })).body);
    expect(stillRunning.status).toBe("running");

    current().send({ type: "jobResult", jobId: running.jobId, status: "succeeded", repositories: [] });
    await expect.poll(async () => Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${running.jobId}`, { cookie: owner })).body).status, { timeout: 2000 }).toBe("succeeded");
    await server.sql`UPDATE jobs SET assigned_at = now() - interval '2 hours' WHERE id = ${running.jobId}`;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(Job.parse((await server.request("GET", `/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${running.jobId}`, { cookie: owner })).body).status).toBe("succeeded");
  });
});
