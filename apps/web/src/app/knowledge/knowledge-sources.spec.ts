import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { ProjectStream } from "../realtime/project-stream";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { hostElement } from "../test-dom";
import { Toasts } from "../ui/toasts";
import { catalogFixture, runFixture, SOURCE_ID, SOURCE_ID_2, sourceFixture } from "./knowledge-connectors-test-helpers";
import { KnowledgeSources, type SourcesNav } from "./knowledge-sources";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const JOB_ID = "00000000-0000-4000-8000-0000000000d1";

describe("KnowledgeSources", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeSources>;
  let sockets: ReturnType<typeof fakeStreamProviders>["sockets"];

  function setup(canScan: boolean, lastScan: { jobId: string; jobNumber: number; at: string } | null, nav: SourcesNav = { source: null, docs: false, doc: null }, catalog = catalogFixture()) {
    const stream = fakeStreamProviders();
    sockets = stream.sockets;
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), stream.providers] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeSources);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("canScan", canScan);
    fixture.componentRef.setInput("lastScan", lastScan);
    fixture.componentRef.setInput("nav", nav);
    fixture.detectChanges();
    http.expectOne(`${KNOWLEDGE_URL}/sources`).flush(catalog);
    fixture.detectChanges();
    return hostElement(fixture);
  }

  /** The detail panel loads the runs of the open source and the maintenance card its settings. */
  function answerDetail(runs = [runFixture()]): void {
    http.expectOne(`${KNOWLEDGE_URL}/sources/${SOURCE_ID}/runs`).flush({ runs });
    fixture.detectChanges();
  }

  function answerMaintenance(): void {
    http.expectOne(`${KNOWLEDGE_URL}/maintenance`).flush({ enabled: false, intervalDays: 7, lastRunAt: null, lastJobId: null, lastJobNumber: null, flaggedCount: 0 });
    fixture.detectChanges();
  }

  afterEach(() => {
    http.match(() => true);
    http.verify();
  });

  it("keeps the stage 1 sources and the last scan with a job link first", () => {
    const element = setup(true, { jobId: JOB_ID, jobNumber: 7, at: "2026-12-10T08:00:00.000Z" });
    answerMaintenance();
    expect(element.textContent).toContain("hello-orca chat");
    expect(element.textContent).toContain("References");
    expect(element.textContent).toContain("Project repositories");
    expect(element.querySelector("[data-testid=knowledge-last-scan]")?.textContent).toContain("job #7");
    expect(element.querySelector("[data-testid=knowledge-scan-job]")?.getAttribute("href")).toContain(JOB_ID);
    expect(element.querySelector("[data-testid=knowledge-later]")).toBeNull();
  });

  it("lists connected sources with status, counters against the limits and the next run", () => {
    const element = setup(true, null, undefined, catalogFixture({ sources: [sourceFixture(), sourceFixture({ id: SOURCE_ID_2, name: "Jira stories", connectorId: "jira", connectorName: "Jira", lastSync: runFixture({ status: "failed", error: "401" }), nextSyncAt: null, schedule: null })] }));
    answerMaintenance();
    const cards = element.querySelectorAll("[data-testid=source-card]");
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain("Confluence space Shop");
    expect(cards[0]?.querySelector("[data-testid=source-status]")?.textContent).toContain("Succeeded");
    expect(cards[0]?.textContent).toContain("2 / 3");
    expect(cards[0]?.textContent).toContain("90,000 / 200,000");
    expect(cards[0]?.querySelector("[data-testid=source-next]")?.textContent).toContain("Next sync");
    expect(cards[0]?.textContent).toContain("5 waiting");
    expect(cards[1]?.querySelector("[data-testid=source-status]")?.textContent).toContain("Failed");
    expect(cards[1]?.querySelector("[data-testid=source-next]")?.textContent).toContain("Only runs when you start it");
  });

  it("shows an empty state, and only managers get the add button", () => {
    const member = setup(false, null, undefined, catalogFixture({ sources: [] }));
    answerMaintenance();
    expect(member.querySelector("[data-testid=sources-empty]")?.textContent).toContain("No connected sources yet.");
    expect(member.querySelector("[data-testid=source-add]")).toBeNull();
  });

  it("opens the add dialog for managers and reports the selected source to the URL", () => {
    const element = setup(true, null);
    answerMaintenance();
    const navChange = vi.fn();
    fixture.componentInstance.navChange.subscribe(navChange);
    element.querySelector<HTMLButtonElement>("[data-testid=source-add]")?.click();
    fixture.detectChanges();
    expect(document.querySelector("[data-testid=source-dialog]")).not.toBeNull();
    element.querySelector<HTMLButtonElement>("[data-testid=source-card]")?.click();
    expect(navChange).toHaveBeenCalledWith({ source: SOURCE_ID });
  });

  it("shows the detail of the open source and reloads everything when the server reports a change", async () => {
    vi.useFakeTimers();
    try {
      const element = setup(true, null, { source: SOURCE_ID, docs: false, doc: null });
      answerDetail();
      answerMaintenance();
      TestBed.inject(ProjectStream).follow(PROJECT_ID);
      expect(element.querySelector("[data-testid=source-detail-title]")?.textContent).toContain("Confluence space Shop");
      sockets[0]?.open();
      sockets[0]?.receive({ type: "knowledgeSourcesChanged", projectId: PROJECT_ID, sourceId: SOURCE_ID });
      await vi.advanceTimersByTimeAsync(400);
      http.expectOne(`${KNOWLEDGE_URL}/sources`).flush(catalogFixture({ sources: [sourceFixture({ name: "Renamed space" })] }));
      http.expectOne(`${KNOWLEDGE_URL}/maintenance`).flush({ enabled: false, intervalDays: 7, lastRunAt: null, lastJobId: null, lastJobNumber: null, flaggedCount: 0 });
      fixture.detectChanges();
      http.expectOne(`${KNOWLEDGE_URL}/sources/${SOURCE_ID}/runs`).flush({ runs: [] });
      fixture.detectChanges();
      expect(element.querySelector("[data-testid=source-detail-title]")?.textContent).toContain("Renamed space");
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a scan and links the created job in a toast", () => {
    const element = setup(true, null);
    answerMaintenance();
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
    const element = setup(false, null);
    answerMaintenance();
    expect(element.querySelector("[data-testid=knowledge-scan-button]")).toBeNull();
    expect(element.textContent).toContain("Only owners and admins can start a scan.");
  });
});
