import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { Project } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { RemoteWorkSection } from "./remote-work-section";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/remote-work`;

function project(remoteWorkAllowed: boolean): Project {
  return { id: PROJECT_ID, workspaceId: WORKSPACE_ID, name: "Mind World", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null, remoteWorkAllowed };
}

describe("RemoteWorkSection", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<RemoteWorkSection>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(RemoteWorkSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("initial", true);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
  });

  function checkbox(): HTMLInputElement {
    const input = hostElement(fixture).querySelector<HTMLInputElement>("[data-testid=remote-work-input]");
    if (input === null) {
      throw new Error("Checkbox is missing");
    }
    return input;
  }

  function stateText(): string {
    return hostElement(fixture).querySelector("[data-testid=remote-work-state]")?.textContent ?? "";
  }

  it("shows the current value", () => {
    expect(checkbox().checked).toBe(true);
    expect(stateText()).toContain("start jobs");
  });

  it("saves the new value and shows the read-only hint", () => {
    checkbox().click();
    const request = http.expectOne(URL);
    expect(request.request.method).toBe("PUT");
    expect(request.request.body).toEqual({ allowed: false });
    request.flush(project(false));
    fixture.detectChanges();
    expect(checkbox().checked).toBe(false);
    expect(stateText()).toContain("read-only");
    expect(hostElement(fixture).querySelector("[data-testid=remote-work-saved]")).not.toBeNull();
  });

  it("restores the checkbox when saving fails", () => {
    checkbox().click();
    http.expectOne(URL).flush({ message: "No" }, { status: 403, statusText: "Forbidden" });
    fixture.detectChanges();
    expect(checkbox().checked).toBe(true);
    expect(hostElement(fixture).querySelector("[data-testid=remote-work-error]")).not.toBeNull();
  });
});
