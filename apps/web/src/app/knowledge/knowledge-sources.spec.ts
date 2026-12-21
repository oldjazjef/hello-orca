import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { hostElement } from "../test-dom";
import { Toasts } from "../ui/toasts";
import { KnowledgeSources } from "./knowledge-sources";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const JOB_ID = "00000000-0000-4000-8000-0000000000d1";

describe("KnowledgeSources", () => {
  function setup(canScan: boolean, lastScan: { jobId: string; jobNumber: number; at: string } | null) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const fixture = TestBed.createComponent(KnowledgeSources);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("canScan", canScan);
    fixture.componentRef.setInput("lastScan", lastScan);
    fixture.detectChanges();
    return { fixture, element: hostElement(fixture), http: TestBed.inject(HttpTestingController) };
  }

  it("explains the sources, shows the last scan with a job link and mentions what comes later", () => {
    const { element } = setup(true, { jobId: JOB_ID, jobNumber: 7, at: "2026-12-10T08:00:00.000Z" });
    expect(element.textContent).toContain("hello-orca chat");
    expect(element.textContent).toContain("References");
    expect(element.textContent).toContain("Project repositories");
    expect(element.querySelector("[data-testid=knowledge-last-scan]")?.textContent).toContain("job #7");
    expect(element.querySelector("[data-testid=knowledge-scan-job]")?.getAttribute("href")).toContain(JOB_ID);
    expect(element.querySelector("[data-testid=knowledge-later]")?.textContent).toContain("Confluence");
  });

  it("starts a scan and links the created job in a toast", () => {
    const { fixture, element, http } = setup(true, null);
    expect(element.textContent).toContain("No scan has been run yet.");
    const scanned = vi.fn();
    fixture.componentInstance.scanned.subscribe(scanned);
    element.querySelector<HTMLButtonElement>("[data-testid=knowledge-scan-button]")?.click();
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/scan` }).flush({ jobId: JOB_ID, jobNumber: 9 });
    expect(scanned).toHaveBeenCalled();
    const toast = TestBed.inject(Toasts).items()[0];
    expect(toast?.text).toContain("job #9");
    expect(toast?.link?.queryParams).toEqual({ tab: "chat", job: JOB_ID });
  });

  it("hides the scan button from members", () => {
    const { element } = setup(false, null);
    expect(element.querySelector("[data-testid=knowledge-scan-button]")).toBeNull();
    expect(element.textContent).toContain("Only owners and admins can start a scan.");
  });
});
