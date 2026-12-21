import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { hostElement } from "../test-dom";
import type { KnowledgeBase } from "./knowledge-api";
import type { KnowledgeRights } from "./knowledge-labels";
import { KnowledgeReview, similarQuery } from "./knowledge-review";
import { detailFixture, entryFixture, KNOWLEDGE_URL, listResponse, PROJECT_ID, USER_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const BASE: KnowledgeBase = { kind: "project", workspaceId: WORKSPACE_ID, projectId: PROJECT_ID };
const REVIEWER: KnowledgeRights = { canCreate: true, canReview: true, canPromoteWorkspace: false, canPromoteInstance: false, userId: USER_ID };
const AGENT = { kind: "agent", userId: null, jobId: null, name: "Agent (job #12)" } as const;

describe("similarQuery", () => {
  it("joins the significant words with or", () => {
    expect(similarQuery("Use pnpm, never npm or yarn")).toBe("pnpm or never or yarn");
  });
});

describe("KnowledgeReview", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeReview>;

  function setup(rights: KnowledgeRights = REVIEWER): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), fakeStreamProviders().providers] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeReview);
    fixture.componentRef.setInput("base", BASE);
    fixture.componentRef.setInput("rights", rights);
    fixture.detectChanges();
    return hostElement(fixture);
  }

  /** Answers the queue request and, per card, the detail and the similar-entries search. */
  function loadQueue(entries: ReturnType<typeof entryFixture>[], approved: ReturnType<typeof entryFixture>[] = []): void {
    http.expectOne((request) => request.url === KNOWLEDGE_URL && request.params.get("status") === "approved").flush(listResponse(approved));
    http.expectOne((request) => request.url === KNOWLEDGE_URL && request.params.get("status") === "proposed").flush(listResponse(entries));
    fixture.detectChanges();
    for (const entry of entries) {
      http.expectOne(`${KNOWLEDGE_URL}/${entry.id}`).flush(
        detailFixture({ ...entry, sources: [{ id: "00000000-0000-4000-8000-0000000000c1", kind: "job", ref: "job #12", url: null, excerpt: "I found this in CLAUDE.md." }] }),
      );
      http.expectOne((request) => request.url === KNOWLEDGE_URL && request.params.get("q") === similarQuery(entry.title)).flush(listResponse([entry, entryFixture({ title: "Existing similar rule" })]));
    }
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  it("shows each proposal with its source excerpt and similar entries (without itself)", () => {
    const element = setup();
    const proposal = entryFixture({ status: "proposed", title: "Use pnpm", createdBy: AGENT });
    loadQueue([proposal]);
    const card = element.querySelector("[data-testid=knowledge-review-card]");
    expect(card?.textContent).toContain("Use pnpm");
    expect(card?.textContent).toContain("Agent (job #12)");
    expect(card?.textContent).toContain("I found this in CLAUDE.md.");
    const similar = element.querySelector("[data-testid=knowledge-review-similar]");
    expect(similar?.textContent).toContain("Existing similar rule");
    expect(similar?.textContent).not.toContain("Use pnpm");
  });

  it("approves a proposal and removes it from the queue", () => {
    const element = setup();
    const proposal = entryFixture({ status: "proposed", createdBy: AGENT });
    loadQueue([proposal]);
    element.querySelector<HTMLButtonElement>("[data-testid=knowledge-review-approve]")?.click();
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/${proposal.id}/approve` }).flush(detailFixture({ ...proposal, status: "approved" }));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=knowledge-review-empty]")).not.toBeNull();
  });

  it("approves the selected proposals in one request", () => {
    const element = setup();
    const first = entryFixture({ status: "proposed", title: "Alpha topic", createdBy: AGENT });
    const second = entryFixture({ status: "proposed", title: "Beta topic", createdBy: AGENT });
    loadQueue([first, second]);
    const boxes = element.querySelectorAll<HTMLInputElement>("[data-testid=knowledge-review-select]");
    boxes[1]?.click();
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>("[data-testid=knowledge-review-bulk]")?.click();
    const request = http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/bulk-approve` });
    expect(request.request.body).toEqual({ ids: [second.id] });
    request.flush({ approved: 1, skipped: 0 });
    http.expectOne((req) => req.url === KNOWLEDGE_URL && req.params.get("status") === "approved").flush(listResponse([]));
    http.expectOne((req) => req.url === KNOWLEDGE_URL && req.params.get("status") === "proposed").flush(listResponse([first]));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=knowledge-review-result]")?.textContent).toContain("1 approved, 0 skipped");
  });

  it("lists entries flagged by the knowledge care with reason and date and clears the flag with \"Still valid\"", () => {
    const element = setup();
    const flagged = entryFixture({ title: "Prices are in CHF", flaggedAt: "2026-12-10T08:00:00.000Z", flaggedReason: "The pricing page now says EUR." });
    loadQueue([], [flagged, entryFixture({ title: "Not flagged" })]);
    const items = element.querySelectorAll("[data-testid=knowledge-review-flagged-item]");
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("Prices are in CHF");
    expect(items[0]?.textContent).toContain("The pricing page now says EUR.");
    element.querySelector<HTMLButtonElement>("[data-testid=knowledge-review-flag-valid]")?.click();
    const outdated = http.expectOne({ method: "PUT", url: `${KNOWLEDGE_URL}/${flagged.id}` });
    expect(outdated.request.body).toEqual({ status: "outdated" });
    outdated.flush(detailFixture({ ...flagged, status: "outdated", flaggedAt: null, flaggedReason: null }));
    const approved = http.expectOne({ method: "PUT", url: `${KNOWLEDGE_URL}/${flagged.id}` });
    expect(approved.request.body).toEqual({ status: "approved" });
    approved.flush(detailFixture({ ...flagged, flaggedAt: null, flaggedReason: null }));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=knowledge-review-flagged]")).toBeNull();
  });

  it("lets people without review rights read but not act", () => {
    const element = setup({ ...REVIEWER, canReview: false });
    loadQueue([entryFixture({ status: "proposed", createdBy: AGENT })]);
    expect(element.querySelector("[data-testid=knowledge-review-approve]")).toBeNull();
    expect(element.querySelector("[data-testid=knowledge-review-bulk]")).toBeNull();
    expect(element.textContent).toContain("Only people who may review");
  });
});
