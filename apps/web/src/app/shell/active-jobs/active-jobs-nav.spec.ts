import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { Component, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { Project } from "@orca/protocol";
import { fakeStreamProviders } from "../../realtime/stream-test-helpers";
import { ACTIVE_JOBS_COLLAPSED_KEY, ActiveJobsNav } from "./active-jobs-nav";
import { activeJob, TEST_PROJECT_ID as PROJECT_ID } from "./active-jobs-test-helpers";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";

const PROJECTS: readonly Project[] = [{ id: PROJECT_ID, workspaceId: WORKSPACE_ID, name: "Spiel", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null }];

@Component({
  imports: [ActiveJobsNav],
  template: `<orca-active-jobs-nav [workspaceId]="workspaceId" [projects]="projects()" />`,
})
class Host {
  readonly workspaceId = WORKSPACE_ID;
  readonly projects = signal(PROJECTS);
}

describe("ActiveJobsNav", () => {
  function setup() {
    localStorage.clear();
    const stream = fakeStreamProviders();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), ...stream.providers] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const element: unknown = fixture.nativeElement;
    if (!(element instanceof HTMLElement)) {
      throw new Error("Kein Element");
    }
    const root = element;
    return { http, fixture, root, sockets: stream.sockets };
  }

  const titles = (root: HTMLElement) => Array.from(root.querySelectorAll("[data-testid=active-job] .agent")).map((node) => node.textContent.trim());

  it("lädt die offenen Jobs, folgt den Projekten live und verlinkt den Job-Thread", () => {
    const { http, fixture, root, sockets } = setup();
    const running = activeJob({});
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/active-jobs`).flush({ jobs: [running] });
    fixture.detectChanges();
    expect(titles(root)).toEqual(["Coder"]);
    expect(root.querySelector("[data-testid=active-job]")?.getAttribute("href")).toBe(`/w/${WORKSPACE_ID}/p/${PROJECT_ID}?job=${running.id}`);

    const socket = sockets[0];
    if (socket === undefined) {
      throw new Error("Kein Socket");
    }
    socket.open();
    expect(socket.sent).toContainEqual({ type: "subscribe", projectIds: [PROJECT_ID] });

    // Ein Koordinator-Lauf wartet auf dich: er steht zuoberst und ist hervorgehoben.
    const coordinator = activeJob({ id: "00000000-0000-4000-8000-000000000002", coordinator: true, agentName: "Koordinator", status: "waiting_for_input" });
    socket.receive({ type: "jobUpdated", projectId: PROJECT_ID, job: coordinator });
    fixture.detectChanges();
    expect(titles(root)).toEqual(["Koordinator", "Coder"]);
    expect(root.querySelector(".job--attention")?.textContent).toContain("Wartet auf dich");
    expect(root.querySelector("[data-testid=active-jobs-attention]")?.textContent).toContain("1");

    // Abgeschlossen: der Job verschwindet.
    socket.receive({ type: "jobUpdated", projectId: PROJECT_ID, job: { ...running, status: "succeeded", finishedAt: "2026-12-16T10:20:00.000Z" } });
    fixture.detectChanges();
    expect(titles(root)).toEqual(["Koordinator"]);

    http.verify();
  });

  it("lässt sich einklappen und merkt sich das", () => {
    const { http, fixture, root } = setup();
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/active-jobs`).flush({ jobs: [] });
    fixture.detectChanges();
    expect(root.querySelector("[data-testid=nav-active-jobs]")?.textContent).toContain("Gerade läuft nichts");
    root.querySelector<HTMLButtonElement>("[data-testid=active-jobs-toggle]")?.click();
    fixture.detectChanges();
    expect(root.querySelector("[data-testid=nav-active-jobs]")).toBeNull();
    expect(localStorage.getItem(ACTIVE_JOBS_COLLAPSED_KEY)).toBe("1");
  });
});
