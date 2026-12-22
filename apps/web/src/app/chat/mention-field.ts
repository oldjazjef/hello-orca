import { type ComponentRef, computed, DestroyRef, Directive, effect, ElementRef, inject, Injectable, input, signal, ViewContainerRef } from "@angular/core";
import type { ContextMentionCandidate } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { activeMention, insertSuggestion, type Suggestion, suggestionsFor } from "./mention-autocomplete";
import { MentionList } from "./mention-list";

/** The project whose references, boards and files a field suggests. */
export interface MentionScope {
  readonly workspaceId: string;
  readonly projectId: string;
}

/** Suggestions per project, shared by all fields of a form; loaded again when a field gets the focus. */
@Injectable({ providedIn: "root" })
export class MentionCandidatesStore {
  private readonly api = inject(ApiClient);
  private readonly byProject = signal<ReadonlyMap<string, readonly ContextMentionCandidate[]>>(new Map());

  candidates(projectId: string): readonly ContextMentionCandidate[] {
    return this.byProject().get(projectId) ?? [];
  }

  refresh(scope: MentionScope): void {
    this.api.listContextMentionCandidates(scope.workspaceId, scope.projectId).subscribe({
      next: ({ candidates }) => {
        this.byProject.update((entries) => new Map(entries).set(scope.projectId, candidates));
      },
      error: () => {
        // Without suggestions a mention can still be typed by hand.
      },
    });
  }
}

/** Space the list needs below the field; with less it opens above (max. height of `MentionList` plus margin). */
const LIST_SPACE_PX = 270;
const GAP_PX = 4;

/**
 * `@` in a text field of a prompt or reference: suggests `@ref:`, `@board:` and `@file:` of the project (arrow keys, Enter
 * or Tab accept, Escape closes). The field keeps its own binding (`formControlName` or `[value]`/`(input)`): an accepted
 * suggestion arrives there as an ordinary `input` event. `[orcaMentions]="null"` switches it off (workspace templates
 * belong to no project). Jobs are not suggested, since prompts outlive them; `@job:12` can still be typed.
 */
@Directive({
  selector: "textarea[orcaMentions], input[orcaMentions]",
  host: {
    "(focus)": "onFocus()",
    "(blur)": "close()",
    "(input)": "sync(false)",
    "(click)": "sync(true)",
    "(keyup)": "sync(true)",
    "(keydown)": "onKeydown($event)",
    "(window:resize)": "place()",
  },
})
export class MentionField {
  readonly scope = input.required<MentionScope | null>({ alias: "orcaMentions" });

  private readonly field = inject<ElementRef<HTMLTextAreaElement | HTMLInputElement>>(ElementRef).nativeElement;
  private readonly container = inject(ViewContainerRef);
  private readonly store = inject(MentionCandidatesStore);

  private readonly text = signal("");
  private readonly caret = signal(0);
  private readonly open = signal(false);
  private readonly activeIndex = signal(0);
  private list: ComponentRef<MentionList> | undefined;

  private readonly candidates = computed(() => {
    const scope = this.scope();
    return scope === null ? [] : this.store.candidates(scope.projectId).filter((candidate) => candidate.kind !== "job");
  });
  private readonly mention = computed(() => (this.open() ? activeMention(this.text(), this.caret()) : undefined));
  private readonly suggestions = computed(() => {
    const mention = this.mention();
    return mention === undefined ? [] : suggestionsFor(mention, [], this.candidates());
  });

  constructor() {
    effect(() => {
      this.render(this.suggestions(), this.activeIndex());
    });
    // Scroll events of containers do not bubble: listen in the capture phase.
    const onScroll = (): void => {
      this.place();
    };
    document.addEventListener("scroll", onScroll, true);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener("scroll", onScroll, true);
      this.list?.destroy();
    });
  }

  protected onFocus(): void {
    const scope = this.scope();
    if (scope !== null) {
      this.store.refresh(scope);
    }
  }

  protected close(): void {
    this.open.set(false);
  }

  /** Takes over text and cursor; moving the cursor (`moved`) does not reopen a list closed with Escape. */
  protected sync(moved: boolean): void {
    this.text.set(this.field.value);
    this.caret.set(this.field.selectionStart ?? this.field.value.length);
    if (!moved) {
      this.activeIndex.set(0);
      this.open.set(true);
    }
  }

  protected onKeydown(event: Event): void {
    const list = this.suggestions();
    if (!(event instanceof KeyboardEvent) || list.length === 0 || event.isComposing) {
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        this.activeIndex.update((index) => (index + 1) % list.length);
        break;
      case "ArrowUp":
        this.activeIndex.update((index) => (index - 1 + list.length) % list.length);
        break;
      case "Escape":
        this.close();
        break;
      case "Enter":
      case "Tab": {
        const suggestion = list[this.activeIndex()] ?? list[0];
        if (event.shiftKey || event.ctrlKey || event.metaKey || suggestion === undefined) {
          return;
        }
        this.choose(suggestion);
        break;
      }
      default:
        return;
    }
    // The key belongs to the list: no line break, no submit, and Escape does not close the dialog around the field.
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private choose(suggestion: Suggestion): void {
    const mention = this.mention();
    if (mention === undefined) {
      return;
    }
    const next = insertSuggestion(this.text(), this.caret(), mention, suggestion);
    if (this.field.maxLength >= 0 && next.text.length > this.field.maxLength) {
      return;
    }
    this.field.value = next.text;
    this.field.setSelectionRange(next.caret, next.caret);
    this.field.focus();
    this.field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  private render(suggestions: readonly Suggestion[], activeIndex: number): void {
    if (suggestions.length === 0) {
      this.list?.destroy();
      this.list = undefined;
      return;
    }
    if (this.list === undefined) {
      this.list = this.container.createComponent(MentionList);
      this.list.instance.chosen.subscribe((suggestion) => {
        this.choose(suggestion);
      });
    }
    this.list.setInput("suggestions", suggestions);
    this.list.setInput("activeIndex", activeIndex);
    this.list.setInput("counts", this.candidates());
    this.place();
  }

  /** Fixed next to the field, so that scrolling containers and dialogs do not clip the list. */
  protected place(): void {
    const element: unknown = this.list?.location.nativeElement;
    if (!(element instanceof HTMLElement)) {
      return;
    }
    const box = this.field.getBoundingClientRect();
    const below = window.innerHeight - box.bottom;
    const above = below < LIST_SPACE_PX && box.top > below;
    Object.assign(element.style, {
      position: "fixed",
      zIndex: "70",
      insetInlineStart: `${String(box.left)}px`,
      inlineSize: `${String(box.width)}px`,
      top: above ? "auto" : `${String(Math.min(box.bottom + GAP_PX, window.innerHeight - Math.min(LIST_SPACE_PX, window.innerHeight)))}px`,
      bottom: above ? `${String(Math.min(window.innerHeight - box.top + GAP_PX, window.innerHeight - Math.min(LIST_SPACE_PX, window.innerHeight)))}px` : "auto",
    });
  }
}
