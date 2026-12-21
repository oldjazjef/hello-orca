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
      throw new Error("Textarea missing");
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

  it("suggests agents and teams after @ and filters while typing", () => {
    type("@");
    expect(suggestionHandles()).toEqual(["code-reviewer", "coder"]);
    type("@cod");
    expect(suggestionHandles()).toEqual(["code-reviewer", "coder"]);
    type("@code-r");
    expect(suggestionHandles()).toEqual(["code-reviewer"]);
  });

  it("accepts the highlighted suggestion with Enter and does not send", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission.body));
    type("hello @cod");
    key("ArrowDown");
    key("Enter");
    expect(textarea().value).toBe("hello @coder ");
    expect(sent).toEqual([]);
    expect(suggestionHandles()).toEqual([]);
  });

  it("sends with Enter and inserts a new line with Shift+Enter", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission.body));
    type("  @coder  hello  ");
    key("Enter", { shiftKey: true });
    expect(sent).toEqual([]);
    key("Enter");
    expect(sent).toEqual(["@coder  hello"]);
  });

  it("sends nothing empty", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission.body));
    type("   ");
    key("Enter");
    expect(sent).toEqual([]);
  });

  it("completes @ref:, @board: and @job: in two steps: category, then the item", () => {
    fixture.componentRef.setInput("contextCandidates", [
      { kind: "ref", key: "mira", label: "Mira", detail: "character", referenceKind: "character", elementCount: null, jobStatus: null },
      { kind: "board", key: "level-ideas", label: "Level ideas", detail: "3 elements", referenceKind: null, elementCount: 3, jobStatus: null },
      { kind: "job", key: "12", label: "Draw the title screen", detail: "@coder", referenceKind: null, elementCount: null, jobStatus: "succeeded" },
    ]);
    fixture.detectChanges();
    type("@");
    expect(suggestionHandles()).toEqual(["code-reviewer", "coder", "ref:", "board:", "job:"]);
    type("use @ref");
    expect(suggestionHandles()).toEqual(["ref:"]);
    key("Enter");
    expect(textarea().value).toBe("use @ref:");
    expect(suggestionHandles()).toEqual(["ref:mira"]);
    expect(hostElement(fixture).querySelector("[data-handle='ref:mira']")?.textContent).toContain("Character");
    key("Tab");
    expect(textarea().value).toBe("use @ref:mira ");
    type("like @job:");
    expect(hostElement(fixture).querySelector("[data-handle='job:12']")?.textContent).toContain("@coder · Succeeded");
    // A context mention starts no task: it is no handle of an agent or team.
    type("@ref:mira for @board:level-ideas");
    expect(hostElement(fixture).querySelector("[data-testid=composer-job-hint]")).toBeNull();
  });

  it("closes the suggestion list with Escape", () => {
    type("@co");
    expect(suggestionHandles().length).toBeGreaterThan(0);
    key("Escape");
    expect(suggestionHandles()).toEqual([]);
  });

  it("indicates that an @mention of an agent starts a task", () => {
    type("@coder please");
    expect(hostElement(fixture).querySelector("[data-testid=composer-job-hint]")?.textContent).toContain("Starts a task for @coder");
  });
  it("shows the kind (agent, team, member) for each suggestion and each handle only once", () => {
    fixture.componentRef.setInput("candidates", [
      { kind: "team", handle: "graphics-team", label: "Team Graphics", detail: "Team" },
      { kind: "agent", handle: "graphics", label: "Designer", detail: "Agent in team Graphics-Team (codex)" },
      { kind: "team", handle: "graphics", label: "Team Graphics old", detail: "Team" },
      { kind: "user", handle: "mia", label: "Mia Muster", detail: "Member" },
    ]);
    fixture.detectChanges();
    type("@");
    expect(suggestionHandles()).toEqual(["graphics", "graphics-team", "mia"]);
    const kinds = Array.from(hostElement(fixture).querySelectorAll("[data-testid=mention-kind]")).map((element) => element.textContent.trim());
    expect(kinds).toEqual(["Agent", "Team", "Member"]);
  });

  describe("Attachments", () => {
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
        throw new Error("Send button missing");
      }
      return button;
    }

    it("uploads a pasted image and sends it even without text", () => {
      const sent: ComposerSubmission[] = [];
      fixture.componentInstance.submitted.subscribe((submission) => sent.push(submission));
      const event = paste([new File(["PNG"], "image.png", { type: "image/png" })]);
      expect(event.defaultPrevented).toBe(true);
      expect(uploads.map((upload) => upload.name)).toEqual([expect.stringMatching(/^pasted-\d{4}-\d{2}-\d{2}-\d{6}\.png$/)]);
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

    it("pastes text from the clipboard (e.g. from Word with an image) as text", () => {
      const event = paste([new File(["PNG"], "image.png", { type: "image/png" })], ["text/plain", "Files"]);
      expect(event.defaultPrevented).toBe(false);
      expect(uploads).toEqual([]);
    });

    it("shows an error on the attachment, blocks sending and removes it on request", () => {
      type("Hello");
      paste([new File(["x"], "report.pdf", { type: "application/pdf" })]);
      uploads[0]?.result.error(new Error("broken"));
      fixture.detectChanges();
      expect(chips()[0]?.dataset["state"]).toBe("error");
      expect(sendButton().disabled).toBe(true);
      hostElement(fixture).querySelector<HTMLButtonElement>("[data-testid=composer-attachment-remove]")?.click();
      fixture.detectChanges();
      expect(chips()).toEqual([]);
      expect(sendButton().disabled).toBe(false);
    });

    it("accepts at most ten files per message", () => {
      paste(Array.from({ length: 12 }, (_, index) => new File(["x"], `file-${String(index)}.txt`, { type: "text/plain" })));
      expect(chips()).toHaveLength(10);
      expect(hostElement(fixture).querySelector("[data-testid=composer-notice]")?.textContent).toContain("At most 10 files");
    });
  });
});
