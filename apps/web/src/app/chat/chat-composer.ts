import { ChangeDetectionStrategy, Component, computed, ElementRef, input, output, signal, viewChild } from "@angular/core";
import { extractMentionHandles, type MentionCandidate } from "@orca/protocol";
import { activeMention, filterCandidates, insertMention, jobTargetsIn } from "./mention-autocomplete";

/**
 * Eingabe für Chat-Nachrichten. Enter sendet, Shift+Enter macht eine neue Zeile. Tippt man `@`, schlägt die
 * Komponente Menschen, Teams und Agents des Projekts vor (Pfeiltasten, Enter oder Tab übernehmen).
 */
@Component({
  selector: "orca-chat-composer",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="composer">
      @if (suggestions().length > 0) {
        <ul class="suggestions" role="listbox" aria-label="@mention-Vorschläge" data-testid="mention-suggestions">
          @for (candidate of suggestions(); track candidate.kind + candidate.handle; let index = $index) {
            <li
              role="option"
              [attr.aria-selected]="index === activeIndex()"
              [class.active]="index === activeIndex()"
              [attr.data-handle]="candidate.handle"
              (mousedown)="$event.preventDefault(); choose(candidate)"
            >
              <strong>&#64;{{ candidate.handle }}</strong>
              <span class="kind" [attr.data-kind]="candidate.kind" data-testid="mention-kind">{{ kindLabel(candidate) }}</span>
              <span>{{ candidate.label }}</span>
              @if (candidate.detail !== null) {
                <small class="hint">{{ candidate.detail }}</small>
              }
            </li>
          }
        </ul>
      }
      <label class="visually-hidden" [attr.for]="inputId()">{{ placeholder() }}</label>
      <textarea
        #input
        [attr.id]="inputId()"
        rows="2"
        [value]="text()"
        [disabled]="disabled()"
        [placeholder]="placeholder()"
        (input)="onInput(input)"
        (click)="onCaret(input)"
        (keyup)="onCaret(input)"
        (keydown)="onKeydown($event, input)"
        (focus)="focused.emit()"
        data-testid="composer-input"
      ></textarea>
      @if (jobTargets().length > 0) {
        <p class="hint" data-testid="composer-job-hint">
          @if (startsJobs()) {
            Startet einen Auftrag für {{ handlesText() }}.
          } @else {
            Ein Auftrag entsteht nur im Hauptkanal.
          }
        </p>
      }
      <div class="actions">
        <span class="hint">Enter sendet · Shift+Enter neue Zeile</span>
        <button type="button" [disabled]="disabled() || text().trim() === ''" (click)="submit()" data-testid="composer-send">Senden</button>
      </div>
    </div>
  `,
  styles: `
    .composer {
      position: relative;
      display: grid;
      gap: 0.25rem;
    }
    textarea {
      font: inherit;
      padding: 0.5rem;
      resize: vertical;
    }
    .actions {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
    }
    .suggestions {
      position: absolute;
      bottom: 100%;
      left: 0;
      right: 0;
      z-index: 1;
      margin: 0 0 0.25rem;
      padding: 0.25rem 0;
      list-style: none;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 6px;
      max-height: 16rem;
      overflow-y: auto;
    }
    .suggestions li {
      display: flex;
      gap: 0.5rem;
      align-items: baseline;
      padding: 0.25rem 0.5rem;
      cursor: pointer;
    }
    .suggestions li.active {
      background: var(--accent);
    }
    .kind {
      flex: none;
      padding: 0 0.375rem;
      border-radius: 4px;
      font-size: 0.75rem;
      line-height: 1.25rem;
      background: var(--muted);
      color: var(--foreground);
    }
    .kind[data-kind="agent"] {
      background: var(--info-bg);
      color: var(--primary);
    }
    .kind[data-kind="team"] {
      background: var(--success-bg);
      color: var(--success-fg);
    }
    .visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
  `,
})
export class ChatComposer {
  /** Kennung für das Label (eindeutig, wenn mehrere Composer auf einer Seite sind). */
  readonly inputId = input.required<string>();
  readonly candidates = input<readonly MentionCandidate[]>([]);
  readonly disabled = input(false);
  /** Im Hauptkanal löst eine @mention an Agent oder Team einen Auftrag aus; im Thread nicht. */
  readonly startsJobs = input(true);
  readonly placeholder = input("Nachricht schreiben …");

  readonly submitted = output<string>();
  readonly focused = output();

  protected readonly text = signal("");
  private readonly caret = signal(0);
  protected readonly activeIndex = signal(0);
  private readonly dismissed = signal(false);
  private readonly input = viewChild.required<ElementRef<HTMLTextAreaElement>>("input");

  protected readonly active = computed(() => activeMention(this.text(), this.caret()));
  protected readonly suggestions = computed(() => {
    const mention = this.active();
    if (mention === undefined || this.dismissed()) {
      return [];
    }
    return filterCandidates(this.candidates(), mention.query);
  });
  protected readonly handles = computed(() => extractMentionHandles(this.text()));
  protected readonly jobTargets = computed(() => jobTargetsIn(this.handles(), this.candidates()));
  protected readonly handlesText = computed(() => this.jobTargets().map((candidate) => `@${candidate.handle}`).join(", "));

  protected onInput(element: HTMLTextAreaElement): void {
    this.dismissed.set(false);
    this.activeIndex.set(0);
    this.text.set(element.value);
    this.caret.set(element.selectionStart);
  }

  protected onCaret(element: HTMLTextAreaElement): void {
    this.caret.set(element.selectionStart);
  }

  protected onKeydown(event: KeyboardEvent, element: HTMLTextAreaElement): void {
    const list = this.suggestions();
    if (list.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        this.activeIndex.update((index) => (index + 1) % list.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        this.activeIndex.update((index) => (index - 1 + list.length) % list.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        this.dismissed.set(true);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        const candidate = list[this.activeIndex()] ?? list[0];
        if (candidate !== undefined) {
          event.preventDefault();
          this.choose(candidate, element);
        }
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      this.submit();
    }
  }

  /** Ersetzt die offene @mention durch den gewählten Vorschlag. */
  choose(candidate: MentionCandidate, element?: HTMLTextAreaElement): void {
    const mention = this.active();
    if (mention === undefined) {
      return;
    }
    const next = insertMention(this.text(), this.caret(), mention, candidate.handle);
    this.text.set(next.text);
    this.caret.set(next.caret);
    this.activeIndex.set(0);
    const target = element ?? this.input().nativeElement;
    target.value = next.text;
    target.setSelectionRange(next.caret, next.caret);
    target.focus();
  }

  submit(): void {
    const body = this.text().trim();
    if (body === "" || this.disabled()) {
      return;
    }
    this.submitted.emit(body);
  }

  /** Leert das Feld, nachdem die Nachricht gespeichert wurde. */
  clear(): void {
    this.text.set("");
    this.caret.set(0);
    this.dismissed.set(false);
    this.input().nativeElement.value = "";
  }

  protected kindLabel(candidate: MentionCandidate): string {
    switch (candidate.kind) {
      case "user":
        return "Mitglied";
      case "team":
        return "Team";
      case "agent":
        return "Agent";
    }
  }
}
