import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, type OnInit, output, viewChild } from "@angular/core";
import { boardAuthorLabel } from "@orca/protocol";
import { formatTime } from "../project/project-files-section";
import { BoardStore } from "./board-store";

/**
 * Popover eines Kommentars auf dem Board: ohne `elementId` das Formular für einen neuen Kommentar, sonst der Kommentar mit
 * Antworten, Antwortfeld, «Erledigt» und Löschen. Position in Bildschirmkoordinaten der Fläche.
 */
@Component({
  selector: "orca-board-comment",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[style.left.px]": "left()",
    "[style.top.px]": "top()",
    "(pointerdown)": "$event.stopPropagation()",
    "(dblclick)": "$event.stopPropagation()",
    "(keydown)": "$event.stopPropagation()",
    "(wheel)": "$event.stopPropagation()",
    role: "dialog",
    "aria-label": "Kommentar",
    "data-testid": "board-comment",
  },
  template: `
    @let id = elementId();
    @if (id === null) {
      <form (submit)="$event.preventDefault(); submitNew(input.value)">
        <textarea #input rows="3" placeholder="Kommentar schreiben …" aria-label="Kommentar" data-testid="board-comment-input" (keydown)="onKey($event, input.value, true)"></textarea>
        <div class="actions">
          <button type="button" class="btn btn-sm btn-ghost" (click)="closed.emit()">Abbrechen</button>
          <button type="submit" class="btn btn-sm btn-primary" data-testid="board-comment-save">Kommentieren</button>
        </div>
      </form>
    } @else if (comment(); as c) {
      <div class="entry">
        <div class="meta"><strong>{{ authorLabel(c.createdBy) }}</strong> · {{ formatTime(c.createdAt) }}</div>
        <p class="body">{{ c.text }}</p>
      </div>
      @for (reply of c.replies; track reply.id) {
        <div class="entry reply">
          <div class="meta"><strong>{{ authorLabel(reply.author) }}</strong> · {{ formatTime(reply.createdAt) }}</div>
          <p class="body">{{ reply.text }}</p>
        </div>
      }
      <form (submit)="$event.preventDefault(); submitReply(id, reply.value); reply.value = ''">
        <textarea #reply #input rows="2" placeholder="Antworten …" aria-label="Antwort" data-testid="board-reply-input" (keydown)="onKey($event, reply.value, false, id, reply)"></textarea>
        <div class="actions">
          <button type="button" class="btn btn-sm btn-ghost danger" (click)="remove(id)">Löschen</button>
          <button type="button" class="btn btn-sm" (click)="toggleResolved(id, c.resolved)">{{ c.resolved ? "Wieder öffnen" : "Erledigt" }}</button>
          <button type="submit" class="btn btn-sm btn-primary">Antworten</button>
        </div>
      </form>
    }
  `,
  styles: `
    :host {
      position: absolute;
      z-index: 6;
      display: grid;
      gap: calc(var(--spacing) * 2);
      inline-size: 18rem;
      max-block-size: 24rem;
      overflow-y: auto;
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--popover);
      color: var(--popover-foreground);
      box-shadow: var(--shadow-lg, var(--shadow-md, var(--shadow-sm)));
      user-select: text;
      cursor: auto;
    }
    .meta {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .meta strong {
      color: var(--foreground);
      font-weight: 600;
    }
    .body {
      margin-block-start: calc(var(--spacing) * 0.5);
      font-size: var(--text-sm);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .reply {
      padding-inline-start: calc(var(--spacing) * 3);
      border-inline-start: 2px solid var(--border);
    }
    textarea {
      inline-size: 100%;
      resize: vertical;
      font: inherit;
      font-size: var(--text-sm);
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: calc(var(--spacing) * 1.5);
      margin-block-start: calc(var(--spacing) * 1.5);
    }
    .danger {
      margin-inline-end: auto;
      color: var(--destructive);
    }
  `,
})
export class BoardComment implements OnInit {
  private readonly store = inject(BoardStore);
  protected readonly formatTime = formatTime;
  protected readonly authorLabel = boardAuthorLabel;

  readonly left = input.required<number>();
  readonly top = input.required<number>();
  readonly elementId = input<string | null>(null);
  readonly created = output<string>();
  readonly closed = output();

  private readonly input = viewChild<ElementRef<HTMLTextAreaElement>>("input");

  protected readonly comment = computed(() => {
    const id = this.elementId();
    const element = id === null ? undefined : this.store.element(id);
    return element?.data.kind === "comment" ? { ...element.data, createdBy: element.createdBy, createdAt: element.createdAt } : undefined;
  });

  ngOnInit(): void {
    setTimeout(() => {
      this.input()?.nativeElement.focus();
    });
  }

  protected onKey(event: KeyboardEvent, value: string, isNew: boolean, id?: string, field?: HTMLTextAreaElement): void {
    if (event.key === "Escape") {
      this.closed.emit();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (isNew) {
        this.submitNew(value);
      } else if (id !== undefined) {
        this.submitReply(id, value);
        if (field !== undefined) {
          field.value = "";
        }
      }
    }
  }

  protected submitNew(value: string): void {
    const text = value.trim();
    if (text !== "") {
      this.created.emit(text);
    }
  }

  protected submitReply(id: string, value: string): void {
    const text = value.trim();
    if (text !== "") {
      this.store.reply(id, text);
    }
  }

  protected toggleResolved(id: string, resolved: boolean): void {
    this.store.update([{ id, patch: { resolved: !resolved } }]);
  }

  protected remove(id: string): void {
    this.store.remove([id]);
    this.closed.emit();
  }
}
