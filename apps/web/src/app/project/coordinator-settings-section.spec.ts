import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { CoordinatorSettingsSection } from "./coordinator-settings-section";
import { hostElement } from "../test-dom";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const COORDINATOR_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/coordinator`;
const WORKSPACE_URL = `/api/workspaces/${WORKSPACE_ID}`;
const PROVIDERS_URL = `/api/workspaces/${WORKSPACE_ID}/model-providers`;

describe("CoordinatorSettingsSection (FR-KOOR-01/03)", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<CoordinatorSettingsSection>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(CoordinatorSettingsSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
  });

  afterEach(() => {
    http.verify();
  });

  function settingsBody(): Record<string, unknown> {
    return { handle: "koordinator", planApprovalRequired: true, maxParallelJobs: 3, prompt: "Plan small.", capability: "claude", model: null, providerId: null };
  }

  function flushLoad(role: "owner" | "admin" | "member"): void {
    fixture.detectChanges();
    http.expectOne(COORDINATOR_URL).flush(settingsBody());
    http.expectOne(WORKSPACE_URL).flush({ id: WORKSPACE_ID, name: "Company", role, members: [] });
    fixture.detectChanges();
    // The provider choice loads the workspace's model providers once it is shown.
    for (const request of http.match(PROVIDERS_URL)) {
      request.flush({ providers: [] });
    }
    fixture.detectChanges();
  }

  it("shows the form to owners and saves approval and prompt", () => {
    flushLoad("owner");
    const element = hostElement(fixture);
    expect(element.querySelector("[data-testid=coordinator-form]")).not.toBeNull();
    expect(element.textContent).toContain("@koordinator");

    const prompt = element.querySelector<HTMLTextAreaElement>("[data-testid=coordinator-prompt-input]");
    if (prompt !== null) {
      prompt.value = "Split into small tasks.";
      prompt.dispatchEvent(new Event("input"));
    }
    const parallel = element.querySelector<HTMLInputElement>("[data-testid=max-parallel-input]");
    expect(parallel?.value).toBe("3");
    expect(element.textContent).toContain("This many jobs run at the same time per runner in this project.");
    if (parallel !== null) {
      parallel.value = "5";
      parallel.dispatchEvent(new Event("input"));
    }
    const approval = element.querySelector<HTMLInputElement>("[data-testid=plan-approval-input]");
    if (approval !== null) {
      approval.checked = false;
      approval.dispatchEvent(new Event("change"));
    }
    const model = element.querySelector<HTMLInputElement>("[data-testid=coordinator-model-input]");
    expect(model?.value).toBe("");
    expect(element.querySelector("#coordinator-models option[value=opus]")).not.toBeNull();
    if (model !== null) {
      model.value = " opus ";
      model.dispatchEvent(new Event("input"));
    }
    fixture.detectChanges();
    element.querySelector("[data-testid=coordinator-form]")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();

    const request = http.expectOne({ method: "PUT", url: COORDINATOR_URL });
    expect(request.request.body).toEqual({ planApprovalRequired: false, maxParallelJobs: 5, prompt: "Split into small tasks.", model: "opus", effort: null, providerId: null });
    request.flush({ handle: "koordinator", planApprovalRequired: false, maxParallelJobs: 5, prompt: "Split into small tasks.", capability: "claude", model: "opus", providerId: null });
    fixture.detectChanges();
  });

  it("shows members only the current state without a form", () => {
    flushLoad("member");
    const element = hostElement(fixture);
    expect(element.querySelector("[data-testid=coordinator-form]")).toBeNull();
    expect(element.querySelector("[data-testid=coordinator-readonly]")?.textContent).toContain("required");
    expect(element.querySelector("[data-testid=max-parallel-readonly]")?.textContent).toContain("3");
  });

  it("rejects values outside 1 to 8 without a request", () => {
    flushLoad("owner");
    const element = hostElement(fixture);
    const parallel = element.querySelector<HTMLInputElement>("[data-testid=max-parallel-input]");
    if (parallel !== null) {
      parallel.value = "9";
      parallel.dispatchEvent(new Event("input"));
    }
    fixture.detectChanges();
    element.querySelector("[data-testid=coordinator-form]")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=coordinator-form-error]")?.textContent).toContain("At most 8");
  });

  it("reports a prompt that is too long without a request", () => {
    flushLoad("admin");
    const element = hostElement(fixture);
    const prompt = element.querySelector<HTMLTextAreaElement>("[data-testid=coordinator-prompt-input]");
    if (prompt !== null) {
      prompt.value = "x".repeat(30001);
      prompt.dispatchEvent(new Event("input"));
    }
    fixture.detectChanges();
    element.querySelector("[data-testid=coordinator-form]")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=coordinator-form-error]")).not.toBeNull();
  });
});
