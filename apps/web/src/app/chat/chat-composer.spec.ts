import { TestBed, type ComponentFixture } from "@angular/core/testing";
import type { MentionCandidate, ProjectFile } from "@orca/protocol";
import { Subject } from "rxjs";
import { ChatComposer, type ChatUploader, type ComposerSubmission } from "./chat-composer";
import { hostElement } from "../test-dom";

const CANDIDATES: MentionCandidate[] = [
  { kind: "agent", handle: "coder", label: "Coder", detail: "claude" },
  { kind: "agent", handle: "code-reviewer", label: "Reviewer", detail: "claude" },
];

describe("ChatComposer", () => {
  let fixture: ComponentFixture<ChatComposer>;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(ChatComposer);
    fixture.componentRef.setInput("inputId", "test-composer");
    fixture.componentRef.setInput("candidates", CANDIDATES);
    fixture.detectChanges();
  });

  function textarea(): HTMLTextAreaElement {
    const element = hostElement(fixture).querySelector("textarea");
    if (!(element instanceof HTMLTextAreaElement)) {
      throw new Error("Textfeld fehlt");
    }
    return element;
  }

  function type(value: string): void {
    const element = textarea();
    element.value = value;
    element.setSelectionRange(value.length, value.length);
    element.dispatchEvent(new Event("input"));
    fixture.detectChanges();
  }

  function key(name: string, options: KeyboardEventInit = {}): void {
    textarea().dispatchEvent(new KeyboardEvent("keydown", { key: name, ...options, cancelable: true }));
    fixture.detectChanges();
  }

  function suggestionHandles(): string[] {
    return Array.from(hostElement(fixture).querySelectorAll<HTMLElement>("[data-handle]")).map((element) => element.dataset["handle"] ?? "");
  }

  it("schlägt nach @ Agents und Teams vor und filtert beim Tippen", () => {
    type("@");
    expect(suggestionHandles()).toEqual(["code-reviewer", "coder"]);
    type("@cod");
    expect(suggestionHandles()).toEqual(["code-reviewer", "coder"]);
    type("@code-r");
    expect(suggestionHandles()).toEqual(["code-reviewer"]);
  });

  it("übernimmt den markierten Vorschlag mit Enter und sendet dabei nicht", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission.body));
    type("hallo @cod");
    key("ArrowDown");
    key("Enter");
    expect(textarea().value).toBe("hallo @coder ");
    expect(sent).toEqual([]);
    expect(suggestionHandles()).toEqual([]);
  });

  it("sendet mit Enter und macht mit Shift+Enter eine neue Zeile", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission.body));
    type("  @coder  hallo  ");
    key("Enter", { shiftKey: true });
    expect(sent).toEqual([]);
    key("Enter");
    expect(sent).toEqual(["@coder  hallo"]);
  });

  it("sendet nichts Leeres", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission.body));
    type("   ");
    key("Enter");
    expect(sent).toEqual([]);
  });

  it("schliesst die vorgeschlagene Liste mit Escape", () => {
    type("@co");
    expect(suggestionHandles().length).toBeGreaterThan(0);
    key("Escape");
    expect(suggestionHandles()).toEqual([]);
  });

  it("zeigt an, dass eine @mention an einen Agent einen Auftrag startet", () => {
    type("@coder bitte");
    expect(hostElement(fixture).querySelector("[data-testid=composer-job-hint]")?.textContent).toContain("Startet einen Auftrag für @coder");
  });
  it("zeigt bei jedem vorschlag die Art (Agent, Team, Mitglied) und jedes Handle nur einmal", () => {
    fixture.componentRef.setInput("candidates", [
      { kind: "team", handle: "grafik-team", label: "Team Grafik", detail: "Team" },
      { kind: "agent", handle: "grafik", label: "Grafiker", detail: "Agent im Team Grafik-Team (codex)" },
      { kind: "team", handle: "grafik", label: "Team Grafik alt", detail: "Team" },
      { kind: "user", handle: "mia", label: "Mia Muster", detail: "Mitglied" },
    ]);
    fixture.detectChanges();
    type("@");
    expect(suggestionHandles()).toEqual(["grafik", "grafik-team", "mia"]);
    const kinds = Array.from(hostElement(fixture).querySelectorAll("[data-testid=mention-kind]")).map((element) => element.textContent.trim());
    expect(kinds).toEqual(["Agent", "Team", "Mitglied"]);
  });

  describe("Anhänge", () => {
    const uploads: { name: string; result: Subject<ProjectFile> }[] = [];
    const uploader: ChatUploader = (name) => {
      const result = new Subject<ProjectFile>();
      uploads.push({ name, result });
      return result;
    };
    const stored = (id: string, path: string): ProjectFile => ({
      id,
      projectId: "6f9619ff-8b86-4d01-b42d-00cf4fc964ff",
      path,
      mimeType: "image/png",
      sizeBytes: 3,
      sha256: "0".repeat(64),
      updatedBy: { kind: "user", userId: null, name: "Ada" },
      createdAt: "2026-12-08T10:00:00.000Z",
      updatedAt: "2026-12-08T10:00:00.000Z",
    });

    beforeEach(() => {
      uploads.length = 0;
      fixture.componentRef.setInput("uploader", uploader);
      fixture.detectChanges();
    });

    function paste(files: File[], types: string[] = ["Files"]): Event {
      const event = new Event("paste", { cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files, types } });
      textarea().dispatchEvent(event);
      fixture.detectChanges();
      return event;
    }

    function chips(): HTMLElement[] {
      return Array.from(hostElement(fixture).querySelectorAll<HTMLElement>("[data-testid=composer-attachment]"));
    }

    function sendButton(): HTMLButtonElement {
      const button = hostElement(fixture).querySelector("[data-testid=composer-send]");
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("Senden fehlt");
      }
      return button;
    }

    it("lädt ein eingefügtes Bild hoch und sendet es auch ohne Text", () => {
      const sent: ComposerSubmission[] = [];
      fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission));
      const event = paste([new File(["PNG"], "image.png", { type: "image/png" })]);
      expect(event.defaultPrevented).toBe(true);
      expect(uploads.map((upload) => upload.name)).toEqual([expect.stringMatching(/^eingefuegt-\d{4}-\d{2}-\d{2}-\d{6}\.png$/)]);
      expect(chips()[0]?.dataset["state"]).toBe("uploading");
      expect(sendButton().disabled).toBe(true);

      uploads[0]?.result.next(stored("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", "chat/2026-12-08/abcd1234-x.png"));
      uploads[0]?.result.complete();
      fixture.detectChanges();
      expect(chips()[0]?.dataset["state"]).toBe("ready");
      expect(sendButton().disabled).toBe(false);
      key("Enter");
      expect(sent).toEqual([{ body: "", fileIds: ["1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed"] }]);

      fixture.componentInstance.clear();
      fixture.detectChanges();
      expect(chips()).toEqual([]);
    });

    it("lässt Text aus der Zwischenablage (z. B. aus Word mit Bild) als Text einfügen", () => {
      const event = paste([new File(["PNG"], "image.png", { type: "image/png" })], ["text/plain", "Files"]);
      expect(event.defaultPrevented).toBe(false);
      expect(uploads).toEqual([]);
    });

    it("zeigt Fehler am Anhang, sperrt das Senden und entfernt ihn auf Wunsch", () => {
      type("Hallo");
      paste([new File(["x"], "bericht.pdf", { type: "application/pdf" })]);
      uploads[0]?.result.error(new Error("kaputt"));
      fixture.detectChanges();
      expect(chips()[0]?.dataset["state"]).toBe("error");
      expect(sendButton().disabled).toBe(true);
      hostElement(fixture).querySelector<HTMLButtonElement>("[data-testid=composer-attachment-remove]")?.click();
      fixture.detectChanges();
      expect(chips()).toEqual([]);
      expect(sendButton().disabled).toBe(false);
    });

    it("nimmt höchstens zehn Dateien je Nachricht", () => {
      paste(Array.from({ length: 12 }, (_, index) => new File(["x"], `datei-${String(index)}.txt`, { type: "text/plain" })));
      expect(chips()).toHaveLength(10);
      expect(hostElement(fixture).querySelector("[data-testid=composer-notice]")?.textContent).toContain("Höchstens 10 Dateien");
    });
  });
});
