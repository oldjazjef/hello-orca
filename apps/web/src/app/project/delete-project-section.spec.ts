import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import type { Project } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { WorkspaceState } from "../workspace/workspace-state";
import { DeleteProjectSection } from "./delete-project-section";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const PROJECT_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}`;

describe("DeleteProjectSection", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<DeleteProjectSection>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(DeleteProjectSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("projectName", "Mind World");
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
  });

  function element(): HTMLElement {
    return hostElement(fixture);
  }

  function type(value: string): void {
    const field = element().querySelector<HTMLInputElement>("[data-testid=delete-project-name]");
    if (field === null) {
      throw new Error("Eingabefeld fehlt");
    }
    field.value = value;
    field.dispatchEvent(new Event("input"));
    fixture.detectChanges();
  }

  function confirmButton(): HTMLButtonElement | null {
    return element().querySelector<HTMLButtonElement>("[data-testid=delete-project-confirm]");
  }

  function openDialog(): void {
    element().querySelector<HTMLButtonElement>("[data-testid=delete-project-open]")?.click();
    fixture.detectChanges();
  }

  it("zeigt die Gefahrenzone und sagt, dass GitHub unberührt bleibt", () => {
    expect(element().textContent).toContain("Gefahrenzone");
    expect(element().textContent).toContain("Repositories, Branches und Pull Requests bleiben");
    expect(confirmButton()).toBeNull();
  });

  it("gibt das Löschen erst mit dem genauen Namen frei, löscht dann und geht zur Übersicht", async () => {
    const state = TestBed.inject(WorkspaceState);
    const project: Project = { id: PROJECT_ID, workspaceId: WORKSPACE_ID, name: "Mind World", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null };
    state.loadContext(WORKSPACE_ID);
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/projects`).flush({ projects: [project] });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/hosts`).flush({ hosts: [] });
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, "navigate").mockResolvedValue(true);

    openDialog();
    expect(confirmButton()?.disabled).toBe(true);
    type("mind world");
    expect(confirmButton()?.disabled).toBe(true);
    type("Mind World");
    expect(confirmButton()?.disabled).toBe(false);

    element().querySelector("[data-testid=delete-project-form]")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();
    const request = http.expectOne(PROJECT_URL);
    expect(request.request.method).toBe("DELETE");
    expect(request.request.body).toEqual({ confirmName: "Mind World" });
    request.flush({ ok: true });
    await fixture.whenStable();

    expect(navigate).toHaveBeenCalledWith(["/w", WORKSPACE_ID]);
    const context = state.context();
    expect(context.kind === "loaded" ? context.projects : undefined).toEqual([]);
  });

  it("zeigt den Fehler des Servers und lässt den Dialog offen", () => {
    openDialog();
    type("Mind World");
    element().querySelector("[data-testid=delete-project-form]")?.dispatchEvent(new Event("submit"));
    http.expectOne(PROJECT_URL).flush({ message: "Dafür fehlt Ihnen die Berechtigung in diesem Workspace." }, { status: 403, statusText: "Forbidden" });
    fixture.detectChanges();
    expect(element().querySelector("[data-testid=delete-project-error]")?.textContent).toContain("Berechtigung");
    expect(confirmButton()?.disabled).toBe(false);
  });
});
