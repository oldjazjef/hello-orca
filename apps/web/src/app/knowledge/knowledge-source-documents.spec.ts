import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { hostElement } from "../test-dom";
import { DOCUMENT_ID, documentFixture, SOURCE_ID, sourceFixture } from "./knowledge-connectors-test-helpers";
import { KnowledgeSourceDocuments } from "./knowledge-source-documents";
import { detailFixture, entryFixture, KNOWLEDGE_URL, listResponse, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

describe("KnowledgeSourceDocuments", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeSourceDocuments>;
  let element: HTMLElement;

  function setup(docId: string | null = null) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeSourceDocuments);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("sources", [sourceFixture()]);
    fixture.componentRef.setInput("sourceId", SOURCE_ID);
    fixture.componentRef.setInput("docId", docId);
    fixture.detectChanges();
    element = hostElement(fixture);
  }

  function answerList(documents = [documentFixture({ snippet: "Invoices are always sent as PDF" })]): void {
    const request = http.expectOne((req) => req.url === `${KNOWLEDGE_URL}/documents` && req.params.get("sourceId") === SOURCE_ID);
    request.flush({ documents, total: documents.length, limit: 30, offset: 0 });
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  it("lists the documents of a source and searches them", async () => {
    vi.useFakeTimers();
    try {
      setup();
      answerList();
      const rows = element.querySelectorAll("[data-testid=documents-row]");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toContain("Checkout flow");
      expect(rows[0]?.textContent).toContain("Extracted");
      expect(rows[0]?.textContent).toContain("Invoices are always sent as PDF");
      const search = element.querySelector<HTMLInputElement>("[data-testid=documents-search]");
      if (search !== null) {
        search.value = "invoice";
        search.dispatchEvent(new Event("input"));
      }
      await vi.advanceTimersByTimeAsync(350);
      const request = http.expectOne((req) => req.url === `${KNOWLEDGE_URL}/documents` && req.params.get("q") === "invoice");
      request.flush({ documents: [], total: 0, limit: 30, offset: 0 });
      fixture.detectChanges();
      expect(element.querySelector("[data-testid=documents-empty]")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a document with the Markdown text, the link to the original and the entries that came from it", () => {
    setup(DOCUMENT_ID);
    answerList();
    http.expectOne(`${KNOWLEDGE_URL}/documents/${DOCUMENT_ID}`).flush(documentFixture());
    const fromDocument = entryFixture({ title: "Invoices go out as PDF", sourceCount: 1 });
    const other = entryFixture({ title: "Unrelated", sourceCount: 1 });
    http.expectOne((req) => req.url === KNOWLEDGE_URL && req.params.get("scope") === "own").flush(listResponse([fromDocument, other]));
    http.expectOne(`${KNOWLEDGE_URL}/${fromDocument.id}`).flush(
      detailFixture({ ...fromDocument, sources: [{ id: "00000000-0000-4000-8000-0000000000e1", kind: "document", ref: `${SOURCE_ID}:page-42`, url: null, excerpt: null }] }),
    );
    http.expectOne(`${KNOWLEDGE_URL}/${other.id}`).flush(detailFixture({ ...other, sources: [{ id: "00000000-0000-4000-8000-0000000000e2", kind: "document", ref: `${SOURCE_ID}:page-7`, url: null, excerpt: null }] }));
    fixture.detectChanges();
    const viewer = element.querySelector("[data-testid=document-viewer]");
    expect(viewer?.querySelector("[data-testid=document-title]")?.textContent).toContain("Checkout flow");
    expect(viewer?.querySelector("[data-testid=document-original]")?.getAttribute("href")).toBe("https://acme.atlassian.net/wiki/spaces/SHOP/pages/42");
    expect(viewer?.querySelector("[data-testid=document-content]")?.textContent).toContain("Invoices are always sent as");
    const entries = viewer?.querySelectorAll("[data-testid=document-entry]");
    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.textContent).toContain("Invoices go out as PDF");
  });

  it("shows plain text as it is", () => {
    setup(DOCUMENT_ID);
    answerList();
    http.expectOne(`${KNOWLEDGE_URL}/documents/${DOCUMENT_ID}`).flush(documentFixture({ mime: "text/plain", content: "# not a heading", extractedAt: null, state: "new" }));
    http.expectOne((req) => req.url === KNOWLEDGE_URL).flush(listResponse([]));
    fixture.detectChanges();
    expect(element.querySelector("pre[data-testid=document-content]")?.textContent).toBe("# not a heading");
    expect(element.querySelector("[data-testid=document-no-entries]")?.textContent).toContain("Not extracted yet");
  });
});
