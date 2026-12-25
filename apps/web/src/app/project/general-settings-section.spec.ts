import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { Project } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { GeneralSettingsSection } from "./general-settings-section";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}`;

describe("GeneralSettingsSection", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<GeneralSettingsSection>;
  let changed: Project[];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(GeneralSettingsSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("name", "Old name");
    fixture.componentRef.setInput("description", "About it");
    changed = [];
    fixture.componentInstance.changed.subscribe((project) => changed.push(project));
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
  });

  function element(testId: string): HTMLElement | null {
    return hostElement(fixture).querySelector<HTMLElement>(`[data-testid=${testId}]`);
  }

  function typeName(value: string): void {
    const input = element("general-name");
    if (!(input instanceof HTMLInputElement)) {
      throw new Error("Name field is missing");
    }
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }

  function submit(): void {
    element("general-save")?.click();
    fixture.detectChanges();
  }

  it("saves the trimmed name with the description and reports the change", () => {
    typeName("  Lumiona ");
    submit();
    const request = http.expectOne(URL);
    expect(request.request.method).toBe("PATCH");
    expect(request.request.body).toEqual({ name: "Lumiona", description: "About it" });
    request.flush({ id: PROJECT_ID, workspaceId: WORKSPACE_ID, name: "Lumiona", description: "About it", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null, remoteWorkAllowed: true });
    fixture.detectChanges();
    expect(changed.map((project) => project.name)).toEqual(["Lumiona"]);
    expect(element("general-saved")).not.toBeNull();
  });

  it("asks for a name instead of saving an empty one", () => {
    typeName("   ");
    submit();
    expect(hostElement(fixture).querySelector("#project-name-error")).not.toBeNull();
  });

  it("shows an error when saving fails", () => {
    submit();
    http.expectOne(URL).flush({ message: "No" }, { status: 403, statusText: "Forbidden" });
    fixture.detectChanges();
    expect(element("general-error")).not.toBeNull();
    expect(changed).toEqual([]);
  });
});
