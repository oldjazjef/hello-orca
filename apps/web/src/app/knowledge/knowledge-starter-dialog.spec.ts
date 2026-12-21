import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { KnowledgeStarterSuggestion } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { KnowledgeStarterDialog } from "./knowledge-starter-dialog";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const IDS = ["00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000a3"] as const;

function suggestion(id: string, title: string): KnowledgeStarterSuggestion {
  return { entryId: id, kind: "rule", title, body: "**Always** do this.", tags: [], scope: "workspace", origin: "Workspace", score: 3 };
}

describe("KnowledgeStarterDialog", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeStarterDialog>;
  let closed: number;
  let added: number[];

  function setup(closeOnEmpty = false): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeStarterDialog);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("closeOnEmpty", closeOnEmpty);
    closed = 0;
    added = [];
    fixture.componentInstance.closed.subscribe(() => {
      closed += 1;
    });
    fixture.componentInstance.added.subscribe((count) => added.push(count));
    fixture.detectChanges();
    return hostElement(fixture);
  }

  afterEach(() => {
    http.verify();
    fixture.destroy();
  });

  it("preselects the best fits and copies the chosen entries", () => {
    const body = setup();
    http.expectOne(`${KNOWLEDGE_URL}/starter-suggestions`).flush({ suggestions: [suggestion(IDS[0], "Strict TypeScript"), suggestion(IDS[1], "Use pnpm"), suggestion(IDS[2], "Conventional commits")] });
    fixture.detectChanges();
    const checks = body.querySelectorAll<HTMLInputElement>("[data-testid=starter-check]");
    expect(checks).toHaveLength(3);
    expect(body.querySelector("[data-testid=starter-count]")?.textContent).toContain("3 selected");

    checks[1]?.click();
    fixture.detectChanges();
    expect(body.querySelector("[data-testid=starter-count]")?.textContent).toContain("2 selected");

    body.querySelector<HTMLButtonElement>("[data-testid=starter-add]")?.click();
    const request = http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/starter` });
    expect(request.request.body).toEqual({ entryIds: [IDS[0], IDS[2]] });
    request.flush({ created: 2, skipped: 0 });
    expect(added).toEqual([2]);
    expect(closed).toBe(1);
  });

  it("can skip without a request", () => {
    const body = setup();
    http.expectOne(`${KNOWLEDGE_URL}/starter-suggestions`).flush({ suggestions: [suggestion(IDS[0], "Strict TypeScript")] });
    fixture.detectChanges();
    body.querySelector<HTMLButtonElement>("[data-testid=starter-skip]")?.click();
    expect(closed).toBe(1);
  });

  it("explains that nothing fits when opened by hand", () => {
    const body = setup();
    http.expectOne(`${KNOWLEDGE_URL}/starter-suggestions`).flush({ suggestions: [] });
    fixture.detectChanges();
    expect(body.querySelector("[data-testid=starter-empty]")).not.toBeNull();
    expect(closed).toBe(0);
  });

  it("closes silently without suggestions right after creating a project", () => {
    const body = setup(true);
    http.expectOne(`${KNOWLEDGE_URL}/starter-suggestions`).flush({ suggestions: [] });
    fixture.detectChanges();
    expect(closed).toBe(1);
    expect(body.querySelector("[data-testid=knowledge-starter]")).toBeNull();
  });

  it("shows the error when copying fails", () => {
    const body = setup();
    http.expectOne(`${KNOWLEDGE_URL}/starter-suggestions`).flush({ suggestions: [suggestion(IDS[0], "Strict TypeScript")] });
    fixture.detectChanges();
    body.querySelector<HTMLButtonElement>("[data-testid=starter-add]")?.click();
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/starter` }).flush({}, { status: 500, statusText: "Server Error" });
    fixture.detectChanges();
    expect(body.querySelector("[data-testid=starter-error]")).not.toBeNull();
    expect(closed).toBe(0);
  });
});
