import { JobListResponse, Schedule, ScheduleListResponse, SidebarScheduleListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SchedulesService } from "../src/schedules/schedules.service.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { agentBody, createProject, createTemplate, instantiate, teamBody } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Schedules (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;
  let projectId: string;
  let service: SchedulesService;

  beforeAll(async () => {
    server = await startServer();
    service = server.app.get(SchedulesService);
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    projectId = await createProject(server, owner, workspaceId);
    const template = await createTemplate(server, owner, workspaceId, teamBody({ agents: [agentBody("dev")] }));
    await instantiate(server, owner, workspaceId, projectId, template.id);
  });

  const base = () => `/api/workspaces/${workspaceId}/projects/${projectId}`;
  const nightly = { title: "Nightly check", instruction: "Check the dependencies.", target: "dev", trigger: { kind: "cron", expression: "0 3 * * *" }, timezone: "Europe/Zurich" };

  async function create(body: Record<string, unknown> = nightly, cookie = owner): Promise<Schedule> {
    const res = await server.request("POST", `${base()}/schedules`, { cookie, body });
    expect(res.status).toBe(201);
    return Schedule.parse(res.body);
  }

  async function list(): Promise<ScheduleListResponse> {
    const res = await server.request("GET", `${base()}/schedules`, { cookie: owner });
    expect(res.status).toBe(200);
    return ScheduleListResponse.parse(res.body);
  }

  async function jobs(): Promise<JobListResponse> {
    const res = await server.request("GET", `${base()}/jobs`, { cookie: owner });
    expect(res.status).toBe(200);
    return JobListResponse.parse(res.body);
  }

  async function makeDue(id: string, minutesAgo = 1): Promise<Date> {
    const due = new Date(Date.now() - minutesAgo * 60_000);
    await server.sql`UPDATE project_schedules SET next_run_at = ${due} WHERE id = ${id}`;
    return due;
  }

  it("creates a schedule with the next run planned; checks target, cron and frequency", async () => {
    const schedule = await create();
    expect(schedule).toMatchObject({ title: "Nightly check", enabled: true, overlap: "skip", catchUp: "once", pauseAfterFailures: 3, lastRun: null, createdBy: { kind: "user" } });
    expect(schedule.nextRunAt).not.toBeNull();
    expect(new Date(schedule.nextRunAt ?? "").getUTCMinutes()).toBe(0);

    expect((await server.request("POST", `${base()}/schedules`, { cookie: owner, body: { ...nightly, target: "nobody" } })).status).toBe(400);
    expect((await server.request("POST", `${base()}/schedules`, { cookie: owner, body: { ...nightly, trigger: { kind: "cron", expression: "* * * * *" } } })).status).toBe(400);
    expect((await server.request("POST", `${base()}/schedules`, { cookie: owner, body: { ...nightly, trigger: { kind: "interval", minutes: 2 } } })).status).toBe(400);
    expect((await server.request("POST", `${base()}/schedules`, { cookie: owner, body: { ...nightly, timezone: "Mars/Olympus" } })).status).toBe(400);

    const listed = await list();
    expect(listed.schedules.map((entry) => entry.id)).toEqual([schedule.id]);
    expect(listed.settings).toEqual({ coordinatorMayManage: false });
    const audit = await server.sql<{ action: string }[]>`SELECT action FROM audit_log WHERE action = 'schedule.changed'`;
    expect(audit).toHaveLength(1);
  });

  it("lets members read but not change", async () => {
    const schedule = await create();
    const member = await registerMember(server, owner, workspaceId, "member", "member@example.com");
    expect((await server.request("GET", `${base()}/schedules`, { cookie: member.cookie })).status).toBe(200);
    expect((await server.request("POST", `${base()}/schedules`, { cookie: member.cookie, body: nightly })).status).toBe(403);
    expect((await server.request("POST", `${base()}/schedules/${schedule.id}/run`, { cookie: member.cookie, body: {} })).status).toBe(403);
    expect((await server.request("DELETE", `${base()}/schedules/${schedule.id}`, { cookie: member.cookie })).status).toBe(403);
  });

  it("starts a due schedule once, links the job and plans the next run; a busy run is skipped", async () => {
    const schedule = await create();
    await makeDue(schedule.id);
    expect(await service.tick()).toBe(1);
    // A second server (or tick) does not start it again.
    expect(await service.tick()).toBe(0);

    const [job] = (await jobs()).jobs;
    expect(job?.schedule).toEqual({ id: schedule.id, title: "Nightly check" });
    expect(job?.instruction).toContain("Check the dependencies.");
    const after = (await list()).schedules[0];
    expect(after?.lastRun?.jobId).toBe(job?.id);
    expect(Date.parse(after?.nextRunAt ?? "")).toBeGreaterThan(Date.now());

    // The job is still queued: with overlap "skip" the next time is left out.
    await makeDue(schedule.id);
    expect(await service.tick()).toBe(0);
    const skipped = (await list()).schedules[0];
    expect(skipped?.lastSkipReason).toBe("previous_running");
    expect(Date.parse(skipped?.nextRunAt ?? "")).toBeGreaterThan(Date.now());
    expect((await jobs()).jobs).toHaveLength(1);

    const sidebar = SidebarScheduleListResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/sidebar-schedules`, { cookie: owner })).body);
    expect(sidebar.schedules.map((entry) => entry.id)).toEqual([schedule.id]);
  });

  it("waits with overlap queue and starts in parallel with overlap parallel", async () => {
    const schedule = await create({ ...nightly, overlap: "queue" });
    await makeDue(schedule.id);
    expect(await service.tick()).toBe(1);
    await makeDue(schedule.id);
    expect(await service.tick()).toBe(0);
    expect((await list()).schedules[0]?.lastSkipReason).toBe("waiting_for_previous");
    // As soon as the previous run has finished, the waiting run starts.
    await server.sql`UPDATE jobs SET status = 'succeeded', finished_at = now() WHERE schedule_id = ${schedule.id}`;
    expect(await service.tick()).toBe(1);

    const parallel = await create({ ...nightly, title: "Parallel", overlap: "parallel" });
    await makeDue(parallel.id);
    expect(await service.tick()).toBe(1);
    await makeDue(parallel.id);
    expect(await service.tick()).toBe(1);
  });

  it("skips a run missed by far when catching up is off", async () => {
    const schedule = await create({ ...nightly, catchUp: "skip" });
    await makeDue(schedule.id, 120);
    expect(await service.tick()).toBe(0);
    expect((await list()).schedules[0]?.lastSkipReason).toBe("missed");
    expect((await jobs()).jobs).toHaveLength(0);
  });

  it("pauses after too many failed runs in a row and counts again after switching on", async () => {
    const schedule = await create({ ...nightly, pauseAfterFailures: 2 });
    for (let run = 0; run < 2; run += 1) {
      await makeDue(schedule.id);
      expect(await service.tick()).toBe(1);
      await server.sql`UPDATE jobs SET status = 'failed', error = 'Tests red', finished_at = now() WHERE schedule_id = ${schedule.id} AND status = 'queued'`;
    }
    expect((await list()).schedules[0]?.consecutiveFailures).toBe(2);
    await makeDue(schedule.id);
    expect(await service.tick()).toBe(0);
    const paused = (await list()).schedules[0];
    expect(paused).toMatchObject({ enabled: false, pausedReason: "failures", nextRunAt: null });
    const notes = await server.sql<{ body: string }[]>`SELECT body FROM chat_messages WHERE kind = 'system' AND body LIKE '%was paused after 2 failed runs%'`;
    expect(notes).toHaveLength(1);

    // Switching on again starts the count from zero.
    const res = await server.request("PUT", `${base()}/schedules/${schedule.id}`, { cookie: owner, body: { ...nightly, pauseAfterFailures: 2, enabled: true } });
    expect(res.status).toBe(200);
    expect(Schedule.parse(res.body)).toMatchObject({ enabled: true, pausedReason: null, consecutiveFailures: 0 });
    await makeDue(schedule.id);
    expect(await service.tick()).toBe(1);
  });

  it("runs by hand, but not twice while the previous run is busy", async () => {
    const schedule = await create();
    const first = await server.request("POST", `${base()}/schedules/${schedule.id}/run`, { cookie: owner, body: {} });
    expect(first.status).toBe(200);
    expect(Schedule.parse(first.body).nextRunAt).toBe(schedule.nextRunAt);
    expect((await server.request("POST", `${base()}/schedules/${schedule.id}/run`, { cookie: owner, body: {} })).status).toBe(409);
    expect((await jobs()).jobs).toHaveLength(1);
  });

  it("deletes a schedule; started jobs stay without the link", async () => {
    const schedule = await create();
    await makeDue(schedule.id);
    await service.tick();
    expect((await server.request("DELETE", `${base()}/schedules/${schedule.id}`, { cookie: owner })).status).toBe(204);
    expect((await list()).schedules).toEqual([]);
    expect((await jobs()).jobs[0]?.schedule).toBeNull();
  });

  it("lets the coordinator manage schedules only if the project allows it", async () => {
    const caller = { projectId, number: 7, coordinator: true, createdByUserId: null };
    const input = { title: "Weekly tidy", instruction: "Tidy up the board.", target: "dev", cron: "0 17 * * 5" };
    const denied = await service.saveForCoordinator(caller, input);
    expect(denied.ok).toBe(false);

    expect((await server.request("PUT", `${base()}/schedule-settings`, { cookie: owner, body: { coordinatorMayManage: true } })).status).toBe(200);
    expect((await service.saveForCoordinator({ ...caller, coordinator: false }, input)).ok).toBe(false);
    const saved = await service.saveForCoordinator(caller, input);
    expect(saved.ok).toBe(true);
    const created = (await list()).schedules[0];
    expect(created).toMatchObject({ title: "Weekly tidy", trigger: { kind: "cron", expression: "0 17 * * 5" }, createdBy: { kind: "coordinator" } });

    // Changing keeps the fields the coordinator does not name.
    const changed = await service.saveForCoordinator(caller, { ...input, id: created?.id, everyMinutes: 60, cron: undefined, enabled: false });
    expect(changed.ok).toBe(true);
    expect((await list()).schedules[0]).toMatchObject({ trigger: { kind: "interval", minutes: 60 }, enabled: false, catchUp: "once" });

    expect((await service.saveForCoordinator(caller, { ...input, cron: "* * * * *" })).ok).toBe(false);
    expect((await service.saveForCoordinator(caller, { ...input, target: "nobody" })).ok).toBe(false);
    expect((await service.deleteForCoordinator(caller, { id: created?.id ?? "" })).ok).toBe(true);
    expect((await list()).schedules).toEqual([]);
    const notes = await server.sql<{ body: string }[]>`SELECT body FROM chat_messages WHERE kind = 'system' AND body LIKE 'The coordinator (#7)%'`;
    expect(notes).toHaveLength(3);
  });
});
