import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { ConnectorSource } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { RUN_ID, runFixture, SOURCE_ID, sourceFixture } from "./knowledge-connectors-test-helpers";
import { KnowledgeSourceDetail } from "./knowledge-source-detail";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

describe("KnowledgeSourceDetail", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeSourceDetail>;
  let element: HTMLElement;

  function setup(source: ConnectorSource = sourceFixture(), canManage = true, runs = [runFixture()]) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeSourceDetail);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("source", source);
    fixture.componentRef.setInput("canManage", canManage);
    fixture.detectChanges();
    http.expectOne(`${KNOWLEDGE_URL}/sources/${SOURCE_ID}/runs`).flush({ runs });
    fixture.detectChanges();
    element = hostElement(fixture);
  }

  function click(testId: string): void {
    element.querySelector<HTMLElement>(`[data-testid=${testId}]`)?.click();
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  it("shows the settings, the counters against the limits and the history of runs with their errors", () => {
    setup(sourceFixture(), true, [
      runFixture({ id: "00000000-0000-4000-8000-00000000c002", status: "failed", seen: 0, created: 0, changed: 0, unchanged: 0, error: "401 Unauthorized: check the API token", trigger: "schedule" }),
      runFixture(),
    ]);
    expect(element.textContent).toContain("Confluence space Shop");
    expect(element.textContent).toContain("build-box");
    expect(element.textContent).toContain("Daily at 03:00");
    expect(element.querySelector("[data-testid=source-next-sync]")?.textContent).toContain("in");
    expect(element.textContent).toContain("2 / 3");
    const runs = element.querySelectorAll("[data-testid=source-run]");
    expect(runs).toHaveLength(2);
    expect(runs[0]?.querySelector("[data-testid=source-run-error]")?.textContent).toContain("401 Unauthorized");
    expect(runs[1]?.textContent).toContain("12 new, 3 changed, 25 unchanged, 0 removed");
  });

  it("starts a sync and offers to cancel a running one", () => {
    setup();
    const changed = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);
    click("source-sync");
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}/sync` }).flush(runFixture({ status: "queued", startedAt: null, finishedAt: null }), { status: 202, statusText: "Accepted" });
    http.expectOne(`${KNOWLEDGE_URL}/sources/${SOURCE_ID}/runs`).flush({ runs: [runFixture({ status: "running", finishedAt: null })] });
    fixture.detectChanges();
    expect(changed).toHaveBeenCalled();
    expect(element.querySelector("[data-testid=source-active-run]")).not.toBeNull();
    expect(element.querySelector<HTMLButtonElement>("[data-testid=source-sync]")?.disabled).toBe(true);
    click("source-cancel-run");
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}/runs/${RUN_ID}/cancel` }).flush(null, { status: 204, statusText: "No Content" });
    http.expectOne(`${KNOWLEDGE_URL}/sources/${SOURCE_ID}/runs`).flush({ runs: [runFixture({ status: "cancelled" })] });
  });

  it("tests the saved connection", () => {
    setup();
    click("source-test-saved");
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}/test` }).flush({ ok: false, error: "No online host", sampleTitle: null, runId: RUN_ID });
    http.expectOne(`${KNOWLEDGE_URL}/sources/${SOURCE_ID}/runs`).flush({ runs: [] });
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=source-test-result]")?.textContent).toContain("No online host");
  });

  it("rotates the webhook token after a confirmation and shows the new one once with the URL", () => {
    setup(sourceFixture({ webhookEnabled: true }));
    click("source-token-rotate");
    expect(element.querySelector("[data-testid=source-token-confirm]")).not.toBeNull();
    click("source-token-rotate-confirm");
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}/webhook-token` }).flush({ source: sourceFixture({ webhookEnabled: true }), webhookToken: "orca-wh-new" });
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=webhook-token]")?.textContent).toBe("orca-wh-new");
    expect(element.querySelector("[data-testid=webhook-url]")?.textContent).toContain(`/api/knowledge/sources/${SOURCE_ID}/webhook`);
  });

  it("deletes only after a confirmation", () => {
    setup();
    const deleted = vi.fn();
    fixture.componentInstance.deleted.subscribe(deleted);
    click("source-delete");
    expect(element.querySelector("[data-testid=source-delete-confirm]")?.textContent).toContain("Confluence space Shop");
    expect(deleted).not.toHaveBeenCalled();
    click("source-delete-confirm-button");
    http.expectOne({ method: "DELETE", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}` }).flush(null, { status: 204, statusText: "No Content" });
    expect(deleted).toHaveBeenCalled();
  });

  it("gives members the facts without the actions", () => {
    setup(sourceFixture(), false);
    expect(element.querySelector("[data-testid=source-actions]")).toBeNull();
    expect(element.querySelector("[data-testid=source-delete]")).toBeNull();
    expect(element.querySelector("[data-testid=source-runs]")).not.toBeNull();
  });
});
