import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { KnowledgeCoverage as Coverage } from "@orca/protocol";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { hostElement } from "../test-dom";
import { KnowledgeCoverage } from "./knowledge-coverage";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000a2";
const C = "00000000-0000-4000-8000-0000000000a3";

describe("KnowledgeCoverage", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeCoverage>;

  function setup(): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), fakeStreamProviders().providers] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeCoverage);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.detectChanges();
    return hostElement(fixture);
  }

  afterEach(() => {
    http.verify();
  });

  it("shows each requirement as open, implemented or tested with its links", () => {
    const element = setup();
    const coverage: Coverage = {
      counts: { open: 1, implemented: 1, tested: 1 },
      items: [
        { entryId: A, title: "Export as PDF", status: "approved", state: "open", jobs: 0, pullRequests: 0, tests: 0 },
        { entryId: B, title: "Dark mode", status: "approved", state: "implemented", jobs: 2, pullRequests: 1, tests: 0 },
        { entryId: C, title: "Two-factor login", status: "proposed", state: "tested", jobs: 1, pullRequests: 1, tests: 3 },
      ],
    };
    http.expectOne(`${KNOWLEDGE_URL}/coverage`).flush(coverage);
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=coverage-summary]")?.textContent).toContain("1 open · 1 implemented · 1 tested");
    const rows = element.querySelectorAll("[data-testid=coverage-row]");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain("Open");
    expect(rows[1]?.textContent).toContain("Implemented");
    expect(rows[1]?.textContent).toContain("2 jobs · 1 pull requests · 0 tests");
    expect(rows[2]?.textContent).toContain("Tested");
    expect(rows[2]?.textContent).toContain("Proposed");
  });

  it("reports the clicked requirement", () => {
    const element = setup();
    const selected: string[] = [];
    fixture.componentInstance.entrySelect.subscribe((id) => selected.push(id));
    http.expectOne(`${KNOWLEDGE_URL}/coverage`).flush({ counts: { open: 1, implemented: 0, tested: 0 }, items: [{ entryId: A, title: "Export as PDF", status: "approved", state: "open", jobs: 0, pullRequests: 0, tests: 0 }] });
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>("[data-testid=coverage-row]")?.click();
    expect(selected).toEqual([A]);
  });

  it("explains an empty project", () => {
    const element = setup();
    http.expectOne(`${KNOWLEDGE_URL}/coverage`).flush({ counts: { open: 0, implemented: 0, tested: 0 }, items: [] });
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=coverage-empty]")).not.toBeNull();
  });

  it("shows a load error", () => {
    const element = setup();
    http.expectOne(`${KNOWLEDGE_URL}/coverage`).flush({}, { status: 500, statusText: "Server Error" });
    fixture.detectChanges();
    expect(element.querySelector("[role=alert]")).not.toBeNull();
  });
});
