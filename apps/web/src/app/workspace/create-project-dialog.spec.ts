import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { hostElement } from "../test-dom";
import { CreateProjectDialog } from "./create-project-dialog";

const WS = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";

describe("CreateProjectDialog", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<CreateProjectDialog>;
  let closed: number;

  function setup(): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(CreateProjectDialog);
    fixture.componentRef.setInput("workspaceId", WS);
    closed = 0;
    fixture.componentInstance.closed.subscribe(() => {
      closed += 1;
    });
    fixture.detectChanges();
    return hostElement(fixture);
  }

  function create(element: HTMLElement): void {
    const name = element.querySelector<HTMLInputElement>("#project-name");
    if (name !== null) {
      name.value = "Web shop";
      name.dispatchEvent(new Event("input"));
    }
    element.querySelector("form")?.dispatchEvent(new Event("submit"));
    http.expectOne({ method: "POST", url: `/api/workspaces/${WS}/projects` }).flush({ id: PROJECT, workspaceId: WS, name: "Web shop", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null, remoteWorkAllowed: true });
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  it("offers knowledge from similar projects after creating, and closes when there is none", () => {
    const element = setup();
    create(element);
    http.expectOne(`/api/workspaces/${WS}/projects/${PROJECT}/knowledge/starter-suggestions`).flush({ suggestions: [] });
    fixture.detectChanges();
    expect(closed).toBe(1);
  });

  it("shows the suggestions in place of the form", () => {
    const element = setup();
    create(element);
    http.expectOne(`/api/workspaces/${WS}/projects/${PROJECT}/knowledge/starter-suggestions`).flush({
      suggestions: [{ entryId: "00000000-0000-4000-8000-0000000000a1", kind: "rule", title: "Strict TypeScript", body: "No any.", tags: [], scope: "workspace", origin: "Workspace", score: 2 }],
    });
    fixture.detectChanges();
    expect(closed).toBe(0);
    expect(element.querySelector("form")).toBeNull();
    expect(element.querySelector("[data-testid=knowledge-starter]")?.textContent).toContain("Strict TypeScript");
  });
});
