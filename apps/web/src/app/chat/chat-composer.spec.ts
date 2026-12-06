import { TestBed, type ComponentFixture } from "@angular/core/testing";
import type { MentionCandidate } from "@orca/protocol";
import { ChatComposer } from "./chat-composer";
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
    fixture.componentInstance.submitted.subscribe((body) => sent.push(body));
    type("hallo @cod");
    key("ArrowDown");
    key("Enter");
    expect(textarea().value).toBe("hallo @coder ");
    expect(sent).toEqual([]);
    expect(suggestionHandles()).toEqual([]);
  });

  it("sendet mit Enter und macht mit Shift+Enter eine neue Zeile", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((body) => sent.push(body));
    type("  @coder  hallo  ");
    key("Enter", { shiftKey: true });
    expect(sent).toEqual([]);
    key("Enter");
    expect(sent).toEqual(["@coder  hallo"]);
  });

  it("sendet nichts Leeres", () => {
    const sent: string[] = [];
    fixture.componentInstance.submitted.subscribe((body) => sent.push(body));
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
});
