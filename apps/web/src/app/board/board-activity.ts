import { ChangeDetectionStrategy, Component, computed, inject, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBot, lucideMessageSquare, lucideUser, lucideX } from "@ng-icons/lucide";
import { type BoardAction, type BoardElementKind, type BoardEvent, type FileAuthor } from "@orca/protocol";
import { formatDateTime, t } from "../i18n/i18n";
import { BoardStore } from "./board-store";
import { BoardUi } from "./board-ui";

/** Side panel of the board: open comments and the history "who did what" (humans and agents). */
@Component({
  selector: "orca-board-activity",
  imports: [NgIcon],
  providers: [provideIcons({ lucideBot, lucideUser, lucideMessageSquare, lucideX })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header>
      <h2>{{ t("board.activity.title") }}</h2>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" [attr.aria-label]="t('board.activity.close')" (click)="ui.sidebarOpen.set(false)">
        <ng-icon name="lucideX" aria-hidden="true" />
      </button>
    </header>

    <section aria-labelledby="board-comments-heading">
      <h3 id="board-comments-heading">{{ t("board.activity.openComments") }}</h3>
      @for (comment of openComments(); track comment.id) {
        <button type="button" class="row" (click)="reveal.emit(comment.id)" data-testid="board-open-comment">
          <ng-icon name="lucideMessageSquare" class="icon" aria-hidden="true" />
          <span class="line">
            <span class="text">{{ comment.text }}</span>
            <span class="meta">{{ comment.author }} · {{ t(comment.replies === 1 ? "board.activity.replyOne" : "board.activity.replyMany", { count: comment.replies }) }}</span>
          </span>
        </button>
      } @empty {
        <p class="hint">{{ t("board.activity.noOpenComments") }}</p>
      }
    </section>

    <section aria-labelledby="board-history-heading">
      <h3 id="board-history-heading">{{ t("board.activity.history") }}</h3>
      @for (event of store.events(); track event.seq) {
        <button type="button" class="row" [disabled]="event.action === 'delete' || store.element(event.elementId) === undefined" (click)="reveal.emit(event.elementId)" data-testid="board-event">
          <ng-icon [name]="event.actor.kind === 'agent' ? 'lucideBot' : 'lucideUser'" class="icon" [class.agent]="event.actor.kind === 'agent'" aria-hidden="true" />
          <span class="line">
            <span class="text"><strong>{{ actorLabel(event.actor) }}</strong> {{ describe(event) }}</span>
            <span class="meta">{{ formatTime(event.createdAt) }}</span>
          </span>
        </button>
      } @empty {
        <p class="hint">{{ t("board.activity.noChanges") }}</p>
      }
    </section>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: calc(var(--spacing) * 4);
      min-block-size: 0;
      overflow-y: auto;
      padding: calc(var(--spacing) * 4);
      background: var(--card);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    h2 {
      font-size: var(--text-base);
    }
    h3 {
      margin-block-end: calc(var(--spacing) * 1.5);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    .row {
      display: flex;
      align-items: flex-start;
      gap: calc(var(--spacing) * 2.5);
      inline-size: 100%;
      padding: calc(var(--spacing) * 2);
      border: 0;
      border-radius: var(--control-radius);
      background: transparent;
      color: var(--foreground);
      text-align: start;
      cursor: pointer;
    }
    .row:hover:not(:disabled) {
      background: var(--muted);
    }
    .row:disabled {
      cursor: default;
    }
    .icon {
      flex: none;
      margin-block-start: 0.15rem;
      color: var(--muted-foreground);
    }
    .icon.agent {
      color: var(--purple-fg);
    }
    .line {
      display: grid;
      min-inline-size: 0;
    }
    .text {
      overflow: hidden;
      font-size: var(--text-sm);
      text-overflow: ellipsis;
    }
    .meta {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
  `,
})
export class BoardActivity {
  protected readonly store = inject(BoardStore);
  protected readonly ui = inject(BoardUi);
  protected readonly t = t;
  protected readonly formatTime = (iso: string): string => formatDateTime(iso, { dateStyle: "short", timeStyle: "short" });

  readonly reveal = output<string>();

  protected readonly openComments = computed(() =>
    this.store.elements().flatMap((element) =>
      element.data.kind === "comment" && !element.data.resolved
        ? [{ id: element.id, text: element.data.text, author: actorLabel(element.createdBy), replies: element.data.replies.length }]
        : [],
    ),
  );

  protected actorLabel(actor: FileAuthor): string {
    return actorLabel(actor);
  }

  protected describe(event: BoardEvent): string {
    return event.action === "reply" ? t("board.activity.event.reply") : eventText(event.action, event.kind);
  }
}

function actorLabel(actor: FileAuthor): string {
  return actor.kind === "agent" ? `${actor.name} (Job #${String(actor.jobNumber)})` : actor.name;
}

/** "added a note", "changed an image", ... */
function eventText(action: Exclude<BoardAction, "reply">, kind: BoardElementKind): string {
  switch (action) {
    case "create":
      return t(`board.activity.event.create.${kind}`);
    case "update":
      return t(`board.activity.event.update.${kind}`);
    case "delete":
      return t(`board.activity.event.delete.${kind}`);
  }
}
