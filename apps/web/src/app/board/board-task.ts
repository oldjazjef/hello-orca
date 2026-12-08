import { ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, output, signal, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideSend, lucideSparkles, lucideX } from "@ng-icons/lucide";
import { boardSelectionSummary, type ChatMessage, MESSAGE_BOARD_ELEMENTS_MAX } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { BoardStore } from "./board-store";
import { BoardUi } from "./board-ui";

/**
 * Auftrag vom Board aus: Mit einer Auswahl erscheint unten «Auftrag starten». Der Text geht wie eine Nachricht im
 * Hauptkanal an den Koordinator; die ausgewählten Elemente reisen als Kontext mit (`boardElementIds`), der Agent sieht sie
 * mit `board_view` an.
 */
@Component({
  selector: "orca-board-task",
  imports: [NgIcon],
  providers: [provideIcons({ lucideSend, lucideSparkles, lucideX })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(keydown)": "$event.stopPropagation()", "(pointerdown)": "$event.stopPropagation()" },
  template: `
    @if (open()) {
      <form class="panel" data-testid="board-task" (submit)="$event.preventDefault(); send()">
        <div class="head">
          <ng-icon name="lucideSparkles" aria-hidden="true" />
          <strong>Auftrag vom Board</strong>
          <span class="hint">{{ summary() }} als Kontext</span>
          <button type="button" class="btn btn-sm btn-icon btn-ghost close" aria-label="Abbrechen" (click)="cancel()"><ng-icon name="lucideX" aria-hidden="true" /></button>
        </div>
        <textarea
          #field
          rows="3"
          placeholder="Was soll damit passieren? z. B. «Mach daraus einen Plan» oder «Setz diese Skizze um»"
          aria-label="Auftrag"
          data-testid="board-task-input"
          [value]="text()"
          (input)="text.set(field.value)"
          (keydown)="onKey($event)"
        ></textarea>
        @if (error(); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
        <div class="actions">
          <span class="hint">Geht an den Koordinator im Chat.</span>
          <button type="submit" class="btn btn-primary btn-sm" data-testid="board-task-send" [disabled]="sending() || text().trim() === ''">
            <ng-icon name="lucideSend" aria-hidden="true" />
            {{ sending() ? "Wird gesendet …" : "Auftrag starten" }}
          </button>
        </div>
      </form>
    } @else if (ids().length > 0) {
      <button type="button" class="btn btn-primary btn-sm launcher" data-testid="board-task-open" [disabled]="tooMany()" [title]="tooMany() ? 'Höchstens ' + max + ' Elemente' : ''" (click)="start()">
        <ng-icon name="lucideSparkles" aria-hidden="true" />
        Auftrag starten · {{ summary() }}
      </button>
    } @else if (sentNote(); as note) {
      <p class="sent" role="status" data-testid="board-task-sent">{{ note }}</p>
    }
  `,
  styles: `
    :host {
      display: flex;
      justify-content: center;
      pointer-events: none;
    }
    .launcher,
    .panel,
    .sent {
      pointer-events: auto;
      box-shadow: var(--shadow-md, var(--shadow-sm));
    }
    .panel {
      display: flex;
      flex-direction: column;
      gap: calc(var(--spacing) * 2);
      inline-size: min(34rem, 100%);
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--radius, var(--control-radius));
      background: var(--card);
      color: var(--card-foreground, var(--foreground));
    }
    .head {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .head .close {
      margin-inline-start: auto;
    }
    textarea {
      resize: vertical;
      min-block-size: 4.5rem;
      font: inherit;
    }
    .actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 2);
    }
    .hint {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .sent {
      margin: 0;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
      border-radius: var(--control-radius);
      background: var(--info-bg);
      color: var(--info-fg);
      font-size: var(--text-sm);
    }
  `,
})
export class BoardTask {
  private readonly store = inject(BoardStore);
  private readonly ui = inject(BoardUi);
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** Der Auftrag ist im Chat angekommen (z. B. um den Chat zu zeigen). */
  readonly started = output<ChatMessage>();

  protected readonly max = MESSAGE_BOARD_ELEMENTS_MAX;
  protected readonly open = signal(false);
  protected readonly text = signal("");
  protected readonly sending = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly sentNote = signal<string | null>(null);
  /** Die Auswahl beim Öffnen; danach darf man weiter klicken, ohne den Kontext zu verlieren. */
  private readonly frozen = signal<readonly string[] | null>(null);
  private readonly field = viewChild<ElementRef<HTMLTextAreaElement>>("field");

  /** Ausgewählte Elemente, die es (noch) gibt. */
  protected readonly ids = computed(() => {
    const ids = this.frozen() ?? [...this.ui.selection()];
    return ids.filter((id) => this.store.element(id) !== undefined);
  });
  protected readonly tooMany = computed(() => this.ids().length > MESSAGE_BOARD_ELEMENTS_MAX);
  protected readonly summary = computed(() => boardSelectionSummary(this.ids().flatMap((id) => this.store.element(id)?.data.kind ?? [])));

  protected start(): void {
    this.frozen.set([...this.ids()]);
    this.error.set(null);
    this.sentNote.set(null);
    this.open.set(true);
    setTimeout(() => this.field()?.nativeElement.focus(), 0);
  }

  protected cancel(): void {
    this.open.set(false);
    this.frozen.set(null);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      this.send();
    } else if (event.key === "Escape") {
      this.cancel();
    }
  }

  protected send(): void {
    const body = this.text().trim();
    const ids = this.ids();
    if (body === "" || ids.length === 0 || this.sending()) {
      return;
    }
    this.sending.set(true);
    this.error.set(null);
    this.api
      .postMessage(this.workspaceId(), this.projectId(), { body, threadId: null, boardElementIds: [...ids] })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (message) => {
          this.sending.set(false);
          this.text.set("");
          this.open.set(false);
          this.frozen.set(null);
          this.ui.clearSelection();
          this.sentNote.set("Auftrag gesendet. Der Koordinator antwortet im Chat.");
          setTimeout(() => {
            this.sentNote.set(null);
          }, 6000);
          this.started.emit(message);
        },
        error: (error: unknown) => {
          this.sending.set(false);
          this.error.set(apiErrorMessage(error, "Der Auftrag konnte nicht gesendet werden."));
        },
      });
  }
}
