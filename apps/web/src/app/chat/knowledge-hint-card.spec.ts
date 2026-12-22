import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { KnowledgeHint, KnowledgeHintEntry } from "@orca/protocol";
import { PROJECT_ID, WORKSPACE_ID } from "../knowledge/knowledge-test-helpers";
import { hostElement } from "../test-dom";
import { ChatStore } from "./chat-store";
import { hintEntryLink, KnowledgeHintCard } from "./knowledge-hint-card";

const ENTRY_ID = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ID = "00000000-0000-4000-8000-0000000000a2";
const HINT_ID = "00000000-0000-4000-8000-0000000000b1";
const ANSWER_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/knowledge/hints/${HINT_ID}/answer`;
const OTHER_PROJECT = "99999999-9999-4999-8999-999999999999";

function entry(overrides: Partial<KnowledgeHintEntry> = {}): KnowledgeHintEntry {
  return { entryId: ENTRY_ID, kind: "rule", title: "Always strict TypeScript", snippet: "No any, Zod at the edges.", scope: "project", projectId: OTHER_PROJECT, origin: "Admin tool", ...overrides };
}

function hint(overrides: Partial<KnowledgeHint> = {}): KnowledgeHint {
  return { id: HINT_ID, mode: "ask", stage: "request", status: "pending", entries: [entry()], appliedEntryIds: [], answeredBy: null, ...overrides };
}

describe("hintEntryLink", () => {
  it("opens an entry of this project in its knowledge tab", () => {
    const link = hintEntryLink(entry({ projectId: PROJECT_ID }), WORKSPACE_ID, PROJECT_ID);
    expect(link.commands).toEqual(["/w", WORKSPACE_ID, "p", PROJECT_ID]);
    expect(link.queryParams).toEqual({ tab: "knowledge", view: null, entry: ENTRY_ID });
  });

  it("opens workspace and instance entries on the knowledge page", () => {
    expect(hintEntryLink(entry({ scope: "workspace", projectId: null }), WORKSPACE_ID, PROJECT_ID).queryParams).toEqual({ scope: null, entry: ENTRY_ID });
    expect(hintEntryLink(entry({ scope: "instance", projectId: null }), WORKSPACE_ID, PROJECT_ID).queryParams).toEqual({ scope: "instance", entry: ENTRY_ID });
  });
});

describe("KnowledgeHintCard", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeHintCard>;

  function setup(value: KnowledgeHint): HTMLElement {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), { provide: ChatStore, useValue: { projectScope: { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID } } }],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeHintCard);
    fixture.componentRef.setInput("hint", value);
    fixture.detectChanges();
    return hostElement(fixture);
  }

  afterEach(() => {
    http.verify();
  });

  it("is collapsed until its heading is clicked, and closes again", () => {
    const element = setup(hint({ mode: "auto", status: "info", entries: [entry(), entry({ entryId: OTHER_ID })] }));
    const toggle = element.querySelector<HTMLButtonElement>("[data-testid=hint-toggle]");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle?.textContent).toContain("2");
    expect(element.querySelector("[data-testid=hint-entries]")).toBeNull();
    expect(element.textContent).not.toContain("These approved entries apply");
    toggle?.click();
    fixture.detectChanges();
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(element.querySelectorAll("[data-testid=hint-entry]")).toHaveLength(2);
    toggle?.click();
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=hint-entries]")).toBeNull();
  });

  it("keeps an open question and its buttons visible while the entries are collapsed", () => {
    const element = setup(hint());
    expect(element.querySelector("[data-testid=hint-entries]")).toBeNull();
    expect(element.textContent).toContain("Apply them in this project too?");
    expect(element.querySelector("[data-testid=hint-yes]")).not.toBeNull();
  });

  it("lists the entries of an information card without buttons", () => {
    const element = setup(hint({ mode: "hints", status: "info", entries: [entry(), entry({ entryId: OTHER_ID, kind: "decision", title: "Use Postgres" })] }));
    element.querySelector<HTMLButtonElement>("[data-testid=hint-toggle]")?.click();
    fixture.detectChanges();
    expect(element.textContent).toContain("Related knowledge");
    expect(element.querySelectorAll("[data-testid=hint-entry]")).toHaveLength(2);
    expect(element.textContent).toContain("from Admin tool");
    expect(element.querySelector("[data-testid=hint-yes]")).toBeNull();
    expect(element.querySelector("[data-testid=hint-outcome]")).toBeNull();
  });

  it("names the stage in the heading", () => {
    expect(setup(hint({ mode: "hints", status: "info", stage: "plan" })).textContent).toContain("Related knowledge for the plan");
  });

  it("applies the entries on Yes and shows who did it", () => {
    const element = setup(hint());
    element.querySelector<HTMLButtonElement>("[data-testid=hint-yes]")?.click();
    const request = http.expectOne({ method: "POST", url: ANSWER_URL });
    expect(request.request.body).toEqual({ choice: "yes" });
    request.flush(hint({ status: "applied", answeredBy: "Eme", appliedEntryIds: [OTHER_ID] }));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=hint-yes]")).toBeNull();
    expect(element.querySelector("[data-testid=hint-outcome]")?.textContent).toContain("Applied by Eme");
  });

  it("sends No and Never", () => {
    const element = setup(hint());
    element.querySelector<HTMLButtonElement>("[data-testid=hint-never]")?.click();
    const request = http.expectOne({ method: "POST", url: ANSWER_URL });
    expect(request.request.body).toEqual({ choice: "never" });
    request.flush(hint({ status: "never" }));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=hint-outcome]")?.textContent).toContain("Won’t be suggested again");
  });

  it("shows the server's error and keeps the buttons", () => {
    const element = setup(hint());
    element.querySelector<HTMLButtonElement>("[data-testid=hint-no]")?.click();
    http.expectOne({ method: "POST", url: ANSWER_URL }).flush({ message: "Already answered" }, { status: 409, statusText: "Conflict" });
    fixture.detectChanges();
    expect(element.querySelector("[role=alert]")).not.toBeNull();
    expect(element.querySelector("[data-testid=hint-yes]")).not.toBeNull();
  });

  it("shows an answered card without buttons", () => {
    const element = setup(hint({ status: "declined" }));
    expect(element.querySelector("[data-testid=hint-yes]")).toBeNull();
    expect(element.querySelector("[data-testid=hint-outcome]")?.textContent).toContain("Not applied");
  });
});
