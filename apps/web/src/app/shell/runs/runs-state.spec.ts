import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { Job, type Project } from "@orca/protocol";
import { fakeStreamProviders } from "../../realtime/stream-test-helpers";
import { RunsState } from "./runs-state";
import { sidebarJob, TEST_PROJECT_ID as PROJECT_ID, testId } from "./runs-test-helpers";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECTS: readonly Project[] = [{ id: PROJECT_ID, workspaceId: WORKSPACE_ID, name: "Spiel", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null }];

describe("RunsState", () => {
  it("lädt die Läufe, folgt den Projekten live und zählt, was auf dich wartet", () => {
    localStorage.clear();
    const stream = fakeStreamProviders();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), ...stream.providers] });
    const http = TestBed.inject(HttpTestingController);
    const state = TestBed.inject(RunsState);
    state.watch(WORKSPACE_ID, PROJECTS);
    const running = sidebarJob({ id: testId(1), number: 1, createdAt: new Date().toISOString(), startedAt: new Date().toISOString() });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/sidebar-jobs`).flush({ jobs: [running] });
    expect(state.activeCount()).toBe(1);

    const socket = stream.sockets[0];
    if (socket === undefined) {
      throw new Error("Kein Socket");
    }
    socket.open();
    expect(socket.sent).toContainEqual({ type: "subscribe", projectIds: [PROJECT_ID] });

    const job = Job.parse(running);
    socket.receive({ type: "jobUpdated", projectId: PROJECT_ID, job: { ...job, status: "waiting_for_input" } });
    expect(state.attentionCount()).toBe(1);
    socket.receive({ type: "jobUpdated", projectId: PROJECT_ID, job: { ...job, status: "succeeded", finishedAt: new Date().toISOString() } });
    expect(state.activeCount()).toBe(0);
    expect(state.groups().find((group) => group.key === "resolved")?.items).toHaveLength(1);

    // Gruppen einklappen merkt sich der Browser; «Gelöst» ist anfangs eingeklappt.
    expect(state.collapsed().has("resolved")).toBe(true);
    state.toggleGroup("inactive");
    expect(JSON.parse(localStorage.getItem("hello-orca.runs-panel.collapsed") ?? "[]")).toEqual(["resolved", "inactive"]);
  });
});
