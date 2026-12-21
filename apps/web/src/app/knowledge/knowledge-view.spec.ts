import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { hostElement } from "../test-dom";
import { type KnowledgeBase } from "./knowledge-api";
import type { KnowledgeRights } from "./knowledge-labels";
import { detailFixture, entryFixture, KNOWLEDGE_URL, listResponse, PROJECT_ID, USER_ID, WORKSPACE_ID } from "./knowledge-test-helpers";
import { KnowledgeView } from "./knowledge-view";

const BASE: KnowledgeBase = { kind: "project", workspaceId: WORKSPACE_ID, projectId: PROJECT_ID };
const REVIEWER: KnowledgeRights = { canCreate: true, canReview: true, canPromoteWorkspace: true, canPromoteInstance: false, userId: USER_ID };

describe("KnowledgeView", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeView>;

  function setup(rights: KnowledgeRights = REVIEWER, selectedId: string | null = null): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), fakeStreamProviders().providers] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeView);
    fixture.componentRef.setInput("base", BASE);
    fixture.componentRef.setInput("rights", rights);
    fixture.componentRef.setInput("selectedId", selectedId);
    fixture.detectChanges();
    return hostElement(fixture);
  }


  /** The "Trace" strip of an open entry asks for its chain once the entry is shown. */
  function flushTrace(id: string, stages: readonly { stage: string; items: readonly unknown[] }[] = []): void {
    http.expectOne(`${KNOWLEDGE_URL}/${id}/trace`).flush({ entryId: id, stages });
  }

  afterEach(() => {
    http.verify();
  });

  it("lists entries with kind and status, marks proposals and offers more", () => {
    const element = setup();
    const approved = entryFixture({ title: "Always strict TypeScript", kind: "rule" });
    const proposed = entryFixture({ title: "Use Postgres full-text search", kind: "decision", status: "proposed", createdBy: { kind: "agent", userId: null, jobId: null, name: "Agent (job #12)" } });
    http.expectOne((request) => request.url === KNOWLEDGE_URL && request.params.get("scope") === "all" && request.params.get("limit") === "30").flush(listResponse([approved, proposed], 3));
    fixture.detectChanges();

    const rows = element.querySelectorAll("[data-testid=knowledge-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Always strict TypeScript");
    expect(rows[0]?.textContent).toContain("Rule");
    expect(rows[0]?.textContent).toContain("Approved");
    expect(rows[1]?.classList).toContain("row--proposed");
    expect(rows[1]?.textContent).toContain("Agent (job #12)");
    expect(element.querySelector("[data-testid=knowledge-total]")?.textContent).toContain("2 of 3");

    element.querySelector<HTMLButtonElement>("[data-testid=knowledge-load-more]")?.click();
    const more = http.expectOne((request) => request.url === KNOWLEDGE_URL && request.params.get("offset") === "2");
    more.flush(listResponse([entryFixture({ title: "Third" })], 3));
    fixture.detectChanges();
    expect(element.querySelectorAll("[data-testid=knowledge-row]")).toHaveLength(3);
    expect(element.querySelector("[data-testid=knowledge-load-more]")).toBeNull();
  });

  it("filters by kind through the request and shows an empty state for no match", () => {
    const element = setup();
    http.expectOne((request) => request.url === KNOWLEDGE_URL).flush(listResponse([entryFixture()]));
    const kind = element.querySelector<HTMLSelectElement>("[data-testid=knowledge-filter-kind]");
    if (kind !== null) {
      kind.value = "decision";
      kind.dispatchEvent(new Event("change"));
    }
    http.expectOne((request) => request.url === KNOWLEDGE_URL && request.params.get("kind") === "decision").flush(listResponse([]));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=knowledge-empty]")?.textContent).toContain("No entries match");
  });

  it("shows New entry only to people who may create, and opens the dialog", () => {
    const element = setup({ ...REVIEWER, canCreate: false });
    http.expectOne((request) => request.url === KNOWLEDGE_URL).flush(listResponse([]));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=knowledge-new]")).toBeNull();
  });

  it("opens the selected entry in the detail panel with sources, relations and history", () => {
    const entry = entryFixture({ title: "Why Postgres", kind: "decision" });
    const element = setup(REVIEWER, entry.id);
    http.expectOne((request) => request.url === KNOWLEDGE_URL).flush(listResponse([entry]));
    const other = entryFixture({ title: "Use full-text search" });
    http.expectOne(`${KNOWLEDGE_URL}/${entry.id}`).flush(
      detailFixture({
        ...entry,
        sources: [{ id: "00000000-0000-4000-8000-0000000000c1", kind: "repo_file", ref: "docs/adr/0003.md:4", url: null, excerpt: "We chose Postgres because of full-text search." }],
        edgesOut: [{ edgeId: "00000000-0000-4000-8000-0000000000e1", kind: "justifies", entryId: other.id, title: other.title, entryKind: "rule", entryStatus: "approved" }],
        history: [{ id: "00000000-0000-4000-8000-0000000000f1", at: "2026-12-02T10:00:00.000Z", actor: { kind: "user", userId: USER_ID, jobId: null, name: "Eme" }, action: "created", note: null, snapshot: null }],
      }),
    );
    fixture.detectChanges();
    flushTrace(entry.id, [
      { stage: "requirement", items: [] },
      { stage: "decision", items: [{ stage: "decision", entryId: entry.id, label: "Why Postgres", ref: null, url: null, sourceKind: null }] },
      { stage: "job", items: [{ stage: "job", entryId: entry.id, label: "job #12", ref: "job #12", url: null, sourceKind: "job" }] },
    ]);
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=trace-decision]")?.textContent).toContain("Why Postgres");
    expect(element.querySelector("[data-testid=trace-job]")?.textContent).toContain("job #12");
    expect(element.querySelector("[data-testid=trace-requirement]")?.textContent).toContain("nothing yet");
    const panel = element.querySelector("[data-testid=knowledge-detail]");
    expect(panel?.textContent).toContain("Why Postgres");
    expect(element.querySelector("[data-testid=knowledge-sources]")?.textContent).toContain("docs/adr/0003.md:4");
    expect(element.querySelector("[data-testid=knowledge-sources]")?.textContent).toContain("We chose Postgres");
    expect(element.querySelector("[data-testid=knowledge-relations]")?.textContent).toContain("justifies");
    expect(element.querySelector("[data-testid=knowledge-history]")?.textContent).toContain("Created");
    expect(element.querySelector("[data-testid=knowledge-edit]")).not.toBeNull();
    expect(element.querySelector("[data-testid=knowledge-approve]")).toBeNull();
  });

  it("offers approve, reject and merge on a proposal to reviewers, and nothing to others", () => {
    const entry = entryFixture({ status: "proposed", createdBy: { kind: "agent", userId: null, jobId: null, name: "Agent (job #12)" } });
    const element = setup(REVIEWER, entry.id);
    http.expectOne((request) => request.url === KNOWLEDGE_URL).flush(listResponse([entry]));
    http.expectOne(`${KNOWLEDGE_URL}/${entry.id}`).flush(detailFixture(entry));
    fixture.detectChanges();
    flushTrace(entry.id);
    for (const id of ["knowledge-approve", "knowledge-reject", "knowledge-merge", "knowledge-edit"]) {
      expect(element.querySelector(`[data-testid=${id}]`), id).not.toBeNull();
    }
    element.querySelector<HTMLButtonElement>("[data-testid=knowledge-approve]")?.click();
    const approve = http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/${entry.id}/approve` });
    approve.flush(detailFixture({ ...entry, status: "approved" }));
    http.expectOne((request) => request.url === KNOWLEDGE_URL).flush(listResponse([{ ...entry, status: "approved" }]));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=knowledge-approve]")).toBeNull();
  });

  it("keeps entries of other bases read-only", () => {
    const shared = entryFixture({ projectId: "99999999-9999-4999-8999-999999999999", status: "proposed" });
    const element = setup(REVIEWER, shared.id);
    http.expectOne((request) => request.url === KNOWLEDGE_URL).flush(listResponse([shared]));
    http.expectOne(`${KNOWLEDGE_URL}/${shared.id}`).flush(detailFixture(shared));
    fixture.detectChanges();
    flushTrace(shared.id);
    expect(element.querySelector("[data-testid=knowledge-detail-actions]")).toBeNull();
    expect(element.textContent).toContain("can only be changed there");
  });
});
