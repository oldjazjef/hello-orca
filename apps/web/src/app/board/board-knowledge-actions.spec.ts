import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import type { BoardElement } from "@orca/protocol";
import { detailFixture, entryFixture, KNOWLEDGE_URL, PROJECT_ID, USER_ID, WORKSPACE_ID } from "../knowledge/knowledge-test-helpers";
import { hostElement } from "../test-dom";
import { Toasts } from "../ui/toasts";
import { ProjectStream } from "../realtime/project-stream";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { BoardKnowledgeActions } from "./board-knowledge-actions";
import { BoardStore } from "./board-store";

const BOARD_ID = "00000000-0000-4000-8000-0000000000b1";
const ELEMENT_ID = "00000000-0000-4000-8000-0000000000a1";
const AUTHOR = { kind: "user", userId: USER_ID, name: "Eme" } as const;

function element(data: BoardElement["data"]): BoardElement {
  return { id: ELEMENT_ID, z: 1, data, createdBy: AUTHOR, updatedBy: AUTHOR, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" };
}

describe("BoardKnowledgeActions", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<BoardKnowledgeActions>;
  let root: HTMLElement;

  function setup(board: BoardElement) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), fakeStreamProviders().providers, BoardStore, ProjectStream] });
    http = TestBed.inject(HttpTestingController);
    const store = TestBed.inject(BoardStore);
    store.start(WORKSPACE_ID, PROJECT_ID);
    store.show(BOARD_ID);
    http.match(() => true);
    fixture = TestBed.createComponent(BoardKnowledgeActions);
    fixture.componentRef.setInput("element", board);
    fixture.detectChanges();
    root = hostElement(fixture);
  }

  afterEach(() => {
    http.match(() => true);
  });

  it("offers to save a note as knowledge, with the kind to choose, and links the new entry", () => {
    setup(element({ kind: "note", x: 0, y: 0, w: 200, h: 200, text: "Invoices are always PDF", color: "#fde68a" }));
    root.querySelector<HTMLButtonElement>("[data-testid=board-save-knowledge]")?.click();
    fixture.detectChanges();
    const kind = root.querySelector<HTMLSelectElement>("[data-testid=board-save-knowledge-kind]");
    if (kind !== null) {
      kind.value = "rule";
      kind.dispatchEvent(new Event("change"));
    }
    root.querySelector<HTMLFormElement>("[data-testid=board-save-knowledge-form]")?.dispatchEvent(new Event("submit"));
    const request = http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/from-board-element` });
    expect(request.request.body).toEqual({ boardId: BOARD_ID, elementId: ELEMENT_ID, kind: "rule" });
    const saved = entryFixture({ kind: "rule", status: "proposed" });
    request.flush(detailFixture(saved));
    const toast = TestBed.inject(Toasts).items()[0];
    expect(toast?.text).toContain("proposal");
    expect(toast?.link?.queryParams).toEqual({ tab: "knowledge", entry: saved.id });
  });

  it("shows the error when saving fails", () => {
    setup(element({ kind: "text", x: 0, y: 0, w: null, fontSize: 24, text: "Hello", color: "#1e1e1e" }));
    root.querySelector<HTMLButtonElement>("[data-testid=board-save-knowledge]")?.click();
    fixture.detectChanges();
    root.querySelector<HTMLFormElement>("[data-testid=board-save-knowledge-form]")?.dispatchEvent(new Event("submit"));
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/from-board-element` }).flush({ message: "The board element has no text." }, { status: 400, statusText: "Bad Request" });
    fixture.detectChanges();
    expect(root.querySelector("[data-testid=board-save-knowledge-error]")?.textContent).toContain("no text");
  });

  it("opens the entry of a knowledge card in the Knowledge tab", () => {
    const entry = entryFixture();
    setup(element({ kind: "knowledge", x: 0, y: 0, w: 260, h: 84, entryId: entry.id, entryKind: "rule", title: entry.title }));
    expect(root.querySelector("[data-testid=board-save-knowledge]")).toBeNull();
    const navigate = vi.spyOn(TestBed.inject(Router), "navigate").mockResolvedValue(true);
    root.querySelector<HTMLButtonElement>("[data-testid=board-open-entry]")?.click();
    expect(navigate).toHaveBeenCalledWith(["/w", WORKSPACE_ID, "p", PROJECT_ID], { queryParams: { tab: "knowledge", view: null, entry: entry.id } });
  });
});
