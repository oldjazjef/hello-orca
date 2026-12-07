import { ChangeDetectionStrategy, Component, computed, ElementRef, input, output, signal, viewChild } from "@angular/core";
import { extractMentionHandles, type MentionCandidate } from "@orca/protocol";
import { Avatar } from "../ui/avatar";
import { Pill, type PillVariant } from "../ui/pill";
import { activeMention, filterCandidates, insertMention, jobTargetsIn } from "./mention-autocomplete";

/**
 * Eingabe für Chat-Nachrichten. Enter sendet, Shift+Enter macht eine neue Zeile. Tippt man `@`, schlägt die
 * Komponente Menschen, Teams und Agents des Projekts vor (Pfeiltasten, Enter oder Tab übernehmen).
 */
@Component({
  selector: "orca-chat-composer",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Pill],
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
              <orca-avatar [name]="candidate.label" size="sm" />
              <strong>&#64;{{ candidate.handle }}</strong>
              <orca-pill [variant]="kindVariant(candidate)" [attr.data-kind]="candidate.kind" data-testid="mention-kind">{{ kindLabel(candidate) }}</orca-pill>
              <span class="label">{{ candidate.label }}</span>
              @if (candidate.detail !== null) {
                <small class="detail">{{ candidate.detail }}</small>
              }
            </li>
          }
        </ul>
      }
      <div class="card-box">
        <label class="sr-only" [attr.for]="inputId()">{{ placeholder() }}</label>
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
          <p class="hint job-hint" data-testid="composer-job-hint">
            @if (startsJobs()) {
              Startet einen Auftrag für {{ handlesText() }}.
            } @else {
              Ein Auftrag entsteht nur im Hauptkanal.
            }
          </p>
        }
        <div class="toolbar">
          <button type="button" class="btn btn-ghost btn-sm" (click)="insertAt(input)" [disabled]="disabled()" data-testid="composer-mention">&#64; Erwähnen</button>
          <span class="hint" [hidden]="compact()">Enter sendet · Shift+Enter neue Zeile</span>
          <button type="button" class="btn btn-primary btn-sm send" [disabled]="disabled() || text().trim() === ''" (click)="submit()" data-testid="composer-send">Senden</button>
        </div>
      </div>
    </div>
  `,
  styles: `
    .composer {
      position: relative;
    }
    .card-box {
      display: grid;
      border: var(--border-width) solid var(--input);
      border-radius: var(--card-radius);
      background: var(--field);
      box-shadow: var(--shadow-sm);
    }
    .card-box:focus-within {
      border-color: var(--ring);
      box-shadow: 0 0 0 var(--focus-width) color-mix(in oklch, var(--ring) 30%, transparent);
    }
    textarea {
      min-block-size: 3.5rem;
      max-block-size: 12rem;
      padding: calc(var(--spacing) * 3.5) calc(var(--spacing) * 4) calc(var(--spacing) * 1);
      border: 0;
      border-radius: var(--card-radius);
      background: transparent;
      box-shadow: none;
      resize: none;
      field-sizing: content;
    }
    textarea:focus-visible {
      box-shadow: none;
    }
    .job-hint {
      padding-inline: calc(var(--spacing) * 4);
    }
    .toolbar {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
    }
    .toolbar .hint {
      font-size: var(--text-xs);
    }
    .send {
      margin-inline-start: auto;
    }
    @media (max-width: 40rem) {
      .toolbar .hint {
        display: none;
      }
    }
    .suggestions {
      position: absolute;
      inset-block-end: 100%;
      inset-inline: 0;
      z-index: 5;
      margin: 0 0 calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 1.5);
      list-style: none;
      background: var(--popover);
      color: var(--popover-foreground);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      box-shadow: var(--shadow-lg);
      max-block-size: 16rem;
      overflow-y: auto;
    }
    .suggestions li {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2);
      border-radius: var(--control-radius);
      cursor: pointer;
    }
    .suggestions li.active,
    .suggestions li:hover {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    .label {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .detail {
      margin-inline-start: auto;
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
  /** Schmale Darstellung (Seitenbereich): ohne Tastaturhinweis. */
  readonly compact = input(false);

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

  /** Fügt ein `@` an der Cursorposition ein und öffnet so die Vorschläge. */
  protected insertAt(element: HTMLTextAreaElement): void {
    const caret = element.selectionStart;
    const before = this.text().slice(0, caret);
    const prefix = before === "" || /\s$/.test(before) ? "@" : " @";
    const next = `${before}${prefix}${this.text().slice(caret)}`;
    const position = before.length + prefix.length;
    this.text.set(next);
    this.caret.set(position);
    this.dismissed.set(false);
    this.activeIndex.set(0);
    element.value = next;
    element.focus();
    element.setSelectionRange(position, position);
  }

  protected kindVariant(candidate: MentionCandidate): PillVariant {
    switch (candidate.kind) {
      case "agent":
        return "info";
      case "team":
        return "success";
      case "user":
        return "neutral";
    }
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
