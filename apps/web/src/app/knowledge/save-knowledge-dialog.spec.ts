import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { hostElement } from "../test-dom";
import { Toasts } from "../ui/toasts";
import { detailFixture, KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";
import { SaveKnowledgeDialog, titleFromMessage } from "./save-knowledge-dialog";

const MESSAGE_ID = "00000000-0000-4000-8000-0000000000bb";

describe("titleFromMessage", () => {
  it("takes the first line without Markdown marks and shortens long ones", () => {
    expect(titleFromMessage("\n## **Always** strict TypeScript\nWhy: fewer bugs")).toBe("Always strict TypeScript");
    expect(titleFromMessage("x".repeat(200))).toHaveLength(120);
    expect(titleFromMessage("   ")).toBe("");
  });
});

describe("SaveKnowledgeDialog", () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(SaveKnowledgeDialog);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("messageId", MESSAGE_ID);
    fixture.componentRef.setInput("body", "We ship on Fridays only.\nReason: support is closed on weekends.");
    fixture.detectChanges();
    return { http, fixture, element: hostElement(fixture) };
  }

  it("prefills the title, posts kind and title and shows a toast with a link to the entry", () => {
    const { http, fixture, element } = setup();
    const title = element.querySelector<HTMLInputElement>("[data-testid=save-knowledge-title]");
    expect(title?.value).toBe("We ship on Fridays only.");
    const kind = element.querySelector<HTMLSelectElement>("[data-testid=save-knowledge-kind]");
    if (kind !== null) {
      kind.value = "decision";
      kind.dispatchEvent(new Event("change"));
    }
    element.querySelector("form")?.dispatchEvent(new Event("submit"));
    const request = http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/from-message` });
    expect(request.request.body).toEqual({ messageId: MESSAGE_ID, kind: "decision", title: "We ship on Fridays only." });
    const entry = detailFixture({ status: "proposed" });
    request.flush(entry);
    fixture.detectChanges();
    const toasts = TestBed.inject(Toasts).items();
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.text).toContain("proposal");
    expect(toasts[0]?.link?.queryParams).toEqual({ tab: "knowledge", entry: entry.id });
    http.verify();
  });

  it("asks for a title instead of sending an empty one", () => {
    const { http, fixture, element } = setup();
    const title = element.querySelector<HTMLInputElement>("[data-testid=save-knowledge-title]");
    if (title !== null) {
      title.value = "  ";
      title.dispatchEvent(new Event("input"));
    }
    element.querySelector("form")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();
    expect(element.querySelector("[role=alert]")?.textContent).toContain("title");
    http.expectNone(`${KNOWLEDGE_URL}/from-message`);
  });
});
