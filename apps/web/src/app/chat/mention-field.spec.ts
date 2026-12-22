import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { ChangeDetectionStrategy, Component, signal } from "@angular/core";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { ContextMentionCandidate } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { MentionField, type MentionScope } from "./mention-field";

const none = { detail: null, referenceKind: null, elementCount: null, jobStatus: null } as const;
const CANDIDATES: ContextMentionCandidate[] = [
  { ...none, kind: "ref", key: "mira", label: "Mira" },
  { ...none, kind: "board", key: "ideas", label: "Ideas" },
  { ...none, kind: "job", key: "12", label: "Draw" },
  { ...none, kind: "file", key: "drafts/my logo.png", label: "my logo.png" },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MentionField],
  template: `<div tabindex="-1" (keydown)="outer.set($event.key)"><textarea [orcaMentions]="scope()" [value]="text()" (input)="text.set(area.value)" #area></textarea></div>`,
})
class Host {
  readonly scope = signal<MentionScope | null>({ workspaceId: "w1", projectId: "p1" });
  readonly text = signal("");
  readonly outer = signal("");
}

describe("MentionField", () => {
  let fixture: ComponentFixture<Host>;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    fixture = TestBed.createComponent(Host);
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  });

  function area(): HTMLTextAreaElement {
    const element = hostElement(fixture).querySelector("textarea");
    if (element === null) {
      throw new Error("Textarea missing");
    }
    return element;
  }

  function type(value: string): void {
    area().value = value;
    area().setSelectionRange(value.length, value.length);
    area().dispatchEvent(new Event("input", { bubbles: true }));
    fixture.detectChanges();
  }

  function key(name: string): void {
    area().dispatchEvent(new KeyboardEvent("keydown", { key: name, cancelable: true, bubbles: true }));
    fixture.detectChanges();
  }

  function shown(): string[] {
    return Array.from(hostElement(fixture).querySelectorAll<HTMLElement>("[data-handle]")).map((element) => element.dataset["handle"] ?? "");
  }

  function load(): void {
    area().dispatchEvent(new Event("focus"));
    http.expectOne("/api/workspaces/w1/projects/p1/context-mention-candidates?files=true").flush({ candidates: CANDIDATES });
  }

  it("suggests references, boards and files (no jobs, no people) and writes the choice into the bound value", () => {
    load();
    type("see @");
    expect(shown()).toEqual(["ref:", "board:", "file:"]);
    key("ArrowDown");
    key("ArrowDown");
    key("Enter");
    expect(fixture.componentInstance.text()).toBe("see @file:");
    expect(shown()).toEqual(['file:"drafts/my logo.png"']);
    key("Tab");
    expect(fixture.componentInstance.text()).toBe('see @file:"drafts/my logo.png" ');
    expect(shown()).toEqual([]);
  });

  it("Escape closes only the list; without a list the key goes on to the surrounding dialog", () => {
    load();
    type("@re");
    key("Escape");
    expect(shown()).toEqual([]);
    expect(fixture.componentInstance.outer()).toBe("");
    key("Escape");
    expect(fixture.componentInstance.outer()).toBe("Escape");
  });

  it("does nothing without a project (workspace template)", () => {
    fixture.componentInstance.scope.set(null);
    fixture.detectChanges();
    area().dispatchEvent(new Event("focus"));
    http.expectNone(() => true);
    type("@");
    expect(shown()).toEqual([]);
  });
});
