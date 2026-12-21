import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { KnowledgeMaintenanceSettings } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { Toasts } from "../ui/toasts";
import { KnowledgeMaintenance } from "./knowledge-maintenance";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const JOB_ID = "00000000-0000-4000-8000-0000000000f1";
const OFF: KnowledgeMaintenanceSettings = { enabled: false, intervalDays: 7, lastRunAt: null, lastJobId: null, lastJobNumber: null, flaggedCount: 0 };

describe("KnowledgeMaintenance", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeMaintenance>;
  let element: HTMLElement;

  function setup(settings: KnowledgeMaintenanceSettings, canManage = true) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeMaintenance);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("canManage", canManage);
    fixture.detectChanges();
    http.expectOne(`${KNOWLEDGE_URL}/maintenance`).flush(settings);
    fixture.detectChanges();
    element = hostElement(fixture);
  }

  afterEach(() => {
    http.verify();
  });

  it("switches the care on and changes the interval in days", () => {
    setup(OFF);
    const toggle = element.querySelector<HTMLInputElement>("[data-testid=maintenance-enabled]");
    toggle?.click();
    const on = http.expectOne({ method: "PUT", url: `${KNOWLEDGE_URL}/maintenance` });
    expect(on.request.body).toEqual({ enabled: true });
    on.flush({ ...OFF, enabled: true });
    fixture.detectChanges();
    const interval = element.querySelector<HTMLInputElement>("[data-testid=maintenance-interval]");
    if (interval !== null) {
      interval.value = "14";
      interval.dispatchEvent(new Event("change"));
    }
    const days = http.expectOne({ method: "PUT", url: `${KNOWLEDGE_URL}/maintenance` });
    expect(days.request.body).toEqual({ intervalDays: 14 });
    days.flush({ ...OFF, enabled: true, intervalDays: 14 });
    fixture.detectChanges();
    expect(element.querySelector<HTMLInputElement>("[data-testid=maintenance-interval]")?.value).toBe("14");
  });

  it("shows the last run with its job and the flagged entries, and runs now", () => {
    setup({ enabled: true, intervalDays: 7, lastRunAt: "2026-12-14T03:00:00.000Z", lastJobId: JOB_ID, lastJobNumber: 31, flaggedCount: 3 });
    expect(element.querySelector("[data-testid=maintenance-last]")?.textContent).toContain("job #31");
    expect(element.querySelector("[data-testid=maintenance-show-flagged]")?.textContent).toContain("3 probably outdated");
    element.querySelector<HTMLButtonElement>("[data-testid=maintenance-run]")?.click();
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/maintenance/run` }).flush({ jobId: JOB_ID, jobNumber: 32, candidates: 14 });
    http.expectOne(`${KNOWLEDGE_URL}/maintenance`).flush({ enabled: true, intervalDays: 7, lastRunAt: "2026-12-21T10:00:00.000Z", lastJobId: JOB_ID, lastJobNumber: 32, flaggedCount: 3 });
    const toast = TestBed.inject(Toasts).items()[0];
    expect(toast?.text).toContain("job #32");
    expect(toast?.link?.queryParams).toEqual({ tab: "chat", job: JOB_ID });
  });

  it("is read-only for members", () => {
    setup(OFF, false);
    expect(element.querySelector<HTMLInputElement>("[data-testid=maintenance-enabled]")?.disabled).toBe(true);
    expect(element.querySelector("[data-testid=maintenance-run]")).toBeNull();
    expect(element.textContent).toContain("Only owners and admins");
  });
});
