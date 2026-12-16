import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { Job, type Project } from "@orca/protocol";
import { fakeStreamProviders } from "../../realtime/stream-test-helpers";
import { RunsState } from "./runs-state";
import { sidebarJob, TEST_PROJECT_ID as PROJECT_ID, testId } from "./runs-test-helpers";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECTS: readonly Project[] = [{ id: PROJECT_ID, workspaceId: WORKSPACE_ID, name: "Game", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null, remoteWorkAllowed: true }];

describe("RunsState", () => {
  it("loads the runs, follows the projects live and counts what waits on you", () => {
    localStorage.clear();
    const stream = fakeStreamProviders();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), ...stream.providers] });
    const http = TestBed.inject(HttpTestingController);
    const state = TestBed.inject(RunsState);
    state.watch(WORKSPACE_ID, PROJECTS);
    const running = sidebarJob({ id: testId(1), number: 1, createdAt: new Date().toISOString(), startedAt: new Date().toISOString() });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/sidebar-jobs`).flush({ jobs: [running] });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/sidebar-schedules`).flush({ schedules: [] });
    expect(state.activeCount()).toBe(1);

    const socket = stream.sockets[0];
    if (socket === undefined) {
      throw new Error("No socket");
    }
    socket.open();
    expect(socket.sent).toContainEqual({ type: "subscribe", projectIds: [PROJECT_ID] });

    const job = Job.parse(running);
    socket.receive({ type: "jobUpdated", projectId: PROJECT_ID, job: { ...job, status: "waiting_for_input" } });
    expect(state.attentionCount()).toBe(1);
    socket.receive({ type: "jobUpdated", projectId: PROJECT_ID, job: { ...job, status: "succeeded", finishedAt: new Date().toISOString() } });
    expect(state.activeCount()).toBe(0);
    expect(state.groups().find((group) => group.key === "resolved")?.items).toHaveLength(1);

    // The browser remembers collapsed groups; «Resolved» starts collapsed.
    expect(state.collapsed().has("resolved")).toBe(true);
    state.toggleGroup("inactive");
    expect(JSON.parse(localStorage.getItem("hello-orca.runs-panel.collapsed") ?? "[]")).toEqual(["resolved", "inactive"]);
  });

  it("lists the switched-on schedules and reloads them when they change", () => {
    localStorage.clear();
    const stream = fakeStreamProviders();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), ...stream.providers] });
    const http = TestBed.inject(HttpTestingController);
    const state = TestBed.inject(RunsState);
    state.watch(WORKSPACE_ID, PROJECTS);
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/sidebar-jobs`).flush({ jobs: [] });
    const schedule = {
      id: testId(9),
      projectId: PROJECT_ID,
      title: "Nightly check",
      target: "dev",
      trigger: { kind: "cron", expression: "0 3 * * *" },
      timezone: "Europe/Zurich",
      nextRunAt: "2026-12-17T02:00:00.000Z",
      lastRun: null,
    };
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/sidebar-schedules`).flush({ schedules: [schedule, { ...schedule, id: testId(10), projectId: testId(11) }] });
    // Schedules of projects outside the workspace view are left out.
    expect(state.schedules().map((entry) => entry.title)).toEqual(["Nightly check"]);

    stream.sockets[0]?.open();
    stream.sockets[0]?.receive({ type: "schedulesChanged", projectId: PROJECT_ID });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/sidebar-schedules`).flush({ schedules: [] });
    expect(state.schedules()).toEqual([]);

    expect(state.scheduledCollapsed()).toBe(false);
    state.toggleScheduled();
    expect(localStorage.getItem("hello-orca.runs-panel.scheduled-collapsed")).toBe("1");
  });
});
