import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, signal, viewChild } from "@angular/core";
import type { ChatMessage, Job } from "@orca/protocol";
import { ProjectStream } from "../realtime/project-stream";
import { ChatComposer, type ChatUploader, type ComposerSubmission } from "./chat-composer";
import { ChatMessageItem, jobThreadRootId } from "./chat-message";
import { ChatStore } from "./chat-store";

/** Abstand zum Ende in Pixeln, ab dem der Chat als «unten» gilt und mitläuft. */
const FOLLOW_THRESHOLD_PX = 48;

/** Eine Nachricht samt Tagestrenner, der vor ihr steht, wenn sie an einem anderen Tag als die vorige geschrieben wurde. */
export interface ChatEntry {
  readonly message: ChatMessage;
  readonly separator: string | null;
}

/** Bezeichnung eines Tages: «Heute», «Gestern» oder das Datum. */
export function dayLabel(iso: string, now: Date): string {
  const date = new Date(iso);
  const startOf = (value: Date): number => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(date)) / 86_400_000);
  if (days === 0) {
    return "Heute";
  }
  if (days === 1) {
    return "Gestern";
  }
  return date.toLocaleDateString("de-CH", { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** Nachrichten mit Tagestrennern. */
export function withSeparators(messages: readonly ChatMessage[], now: Date): ChatEntry[] {
  let previous: string | undefined;
  return messages.map((message) => {
    const day = new Date(message.createdAt).toDateString();
    const separator = day === previous ? null : dayLabel(message.createdAt, now);
    previous = day;
    return { message, separator };
  });
}

/**
 * Der Hauptkanal eines Projekts (FR-CHAT-01) über die ganze Höhe: Die Nachrichtenliste scrollt, der Composer bleibt
 * unten. Neue Nachrichten scrollen mit, solange man unten ist; sonst erscheint der Hinweis «Neue Nachrichten».
 * Der Zustand (`ChatStore`) stellt die Projektseite bereit, damit Chat, Jobs und Seitenbereich ihn teilen.
 */
@Component({
  selector: "orca-project-chat",
  imports: [ChatMessageItem, ChatComposer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="chat" aria-label="Chat">
      <div class="scroller" #scroller (scroll)="onScroll()" tabindex="-1">
        <div class="inner" #inner>
          @if (store.loadError(); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          @if (store.nextCursor() !== null) {
            <button type="button" class="older" (click)="store.loadOlder()" [disabled]="store.loadingOlder()" data-testid="load-older">Ältere laden</button>
          }
          @if (store.messages().length === 0 && store.loadError() === null) {
            <p class="hint empty" data-testid="chat-empty">Noch keine Nachrichten. Mit @ schlagen Sie Agents und Teams vor; ein Auftrag entsteht beim Senden.</p>
          }
          <ol class="messages" data-testid="chat-messages" aria-live="polite" aria-relevant="additions">
            @for (entry of entries(); track entry.message.id) {
              @if (entry.separator; as label) {
                <li class="separator" role="separator"><span>{{ label }}</span></li>
              }
              <li>
                <orca-chat-message
                  [message]="entry.message"
                  [job]="jobOf(entry.message.jobId)"
                  [selected]="isSelected(entry.message)"
                  [showPreviews]="isLatestCard(entry.message)"
                  (openThread)="store.openThread($event)"
                />
              </li>
            }
          </ol>
        </div>
      </div>
      @if (unseen()) {
        <button type="button" class="btn btn-primary btn-sm unseen" (click)="jumpToEnd()" data-testid="new-messages">Neue Nachrichten ↓</button>
      }
      <div class="foot">
        <orca-chat-composer
          inputId="chat-composer"
          [placeholder]="placeholder()"
          [candidates]="store.candidates()"
          [disabled]="store.posting()"
          (focused)="store.refreshCandidates()"
          [uploader]="upload"
          (submitted)="send($event)"
        />
        @if (store.postError(); as message) {
          <p class="field-error" role="alert" data-testid="post-error">{{ message }}</p>
        }
        <span class="status hint" role="status" data-testid="stream-status">{{ stream.connectionLabel() }}</span>
      </div>
    </section>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      flex: 1;
    }
    .chat {
      position: relative;
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      flex: 1;
    }
    .scroller {
      flex: 1;
      min-block-size: 0;
      overflow-y: auto;
      padding: calc(var(--spacing) * 5) calc(var(--spacing) * 6) 0;
    }
    .scroller:focus {
      outline: none;
    }
    .inner {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 2);
      max-inline-size: 56rem;
    }
    .older {
      justify-self: center;
    }
    .empty {
      padding-block: calc(var(--spacing) * 6);
    }
    .messages {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
    }
    .separator {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      margin-block: calc(var(--spacing) * 3);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-weight: 600;
    }
    .separator::before,
    .separator::after {
      content: "";
      flex: 1;
      border-block-start: var(--border-width) solid var(--border);
    }
    .unseen {
      position: absolute;
      inset-inline-start: 50%;
      inset-block-end: 8rem;
      transform: translateX(-50%);
      box-shadow: var(--shadow-lg);
    }
    .foot {
      display: grid;
      gap: calc(var(--spacing) * 1);
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 6) calc(var(--spacing) * 3);
      max-inline-size: calc(56rem + var(--spacing) * 12);
      inline-size: 100%;
    }
    .status {
      justify-self: end;
      font-size: var(--text-xs);
    }
    @media (max-width: 40rem) {
      .scroller {
        padding-inline: calc(var(--spacing) * 3);
      }
      .foot {
        padding-inline: calc(var(--spacing) * 3);
      }
    }
  `,
})
export class ProjectChat {
  protected readonly store = inject(ChatStore);
  protected readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);
  private readonly composer = viewChild.required(ChatComposer);
  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>("scroller");
  private readonly inner = viewChild.required<ElementRef<HTMLElement>>("inner");

  readonly projectName = input("");

  protected readonly entries = computed(() => withSeparators(this.store.messages(), new Date()));
  /** Je Job die neueste Nachricht im Hauptkanal: nur ihre Karte zeigt die Bildvorschau, damit sie nicht doppelt steht. */
  private readonly latestCardByJob = computed(() => {
    const latest = new Map<string, string>();
    for (const message of this.store.messages()) {
      if (message.jobId !== null) {
        latest.set(message.jobId, message.id);
      }
    }
    return latest;
  });
  protected readonly placeholder = computed(() => {
    const name = this.projectName();
    return `Nachricht an ${name === "" ? "den Chat" : `#${name}`} … ohne @ antwortet der Koordinator`;
  });
  /** Ob der Chat mitläuft (Benutzer ist unten). */
  private readonly following = signal(true);
  protected readonly unseen = signal(false);
  private lastNewest: string | null = null;

  constructor() {
    // Wächst der Inhalt nachträglich (Plan-Karten laden asynchron), läuft der Chat weiter mit, solange man unten ist.
    afterNextRender(() => {
      if (typeof ResizeObserver === "undefined") {
        return;
      }
      const observer = new ResizeObserver(() => {
        if (this.following()) {
          const element = this.scroller().nativeElement;
          element.scrollTop = element.scrollHeight;
        }
      });
      observer.observe(this.inner().nativeElement);
      this.destroyRef.onDestroy(() => {
        observer.disconnect();
      });
    });
    // Nach dem Rendern ans Ende springen, solange der Benutzer unten ist; sonst den Hinweis zeigen.
    afterRenderEffect(() => {
      const newest = this.store.messages().at(-1)?.id ?? null;
      const element = this.scroller().nativeElement;
      if (this.following() || this.lastNewest === null) {
        element.scrollTop = element.scrollHeight;
      } else if (newest !== this.lastNewest) {
        // Nur eine neue letzte Nachricht zählt; ältere nachgeladene Nachrichten stehen oben.
        this.unseen.set(true);
      }
      this.lastNewest = newest;
    });
  }

  protected jobOf(jobId: string | null): Job | undefined {
    return jobId === null ? undefined : this.store.jobById().get(jobId);
  }

  protected isLatestCard(message: ChatMessage): boolean {
    return message.jobId !== null && this.latestCardByJob().get(message.jobId) === message.id;
  }

  /** Gehört die Nachricht zum Thread, der im Seitenbereich offen ist? */
  protected isSelected(message: ChatMessage): boolean {
    return message.jobId !== null && this.store.openThreadId() === jobThreadRootId(message, this.jobOf(message.jobId));
  }

  protected onScroll(): void {
    const element = this.scroller().nativeElement;
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_THRESHOLD_PX;
    this.following.set(atEnd);
    if (atEnd) {
      this.unseen.set(false);
    }
  }

  protected jumpToEnd(): void {
    const element = this.scroller().nativeElement;
    element.scrollTop = element.scrollHeight;
    this.following.set(true);
    this.unseen.set(false);
  }

  protected readonly upload: ChatUploader = (name, content) => this.store.uploadChatFile(name, content);

  protected send(submission: ComposerSubmission): void {
    this.store.post(
      submission.body,
      null,
      () => {
        this.composer().clear();
        this.following.set(true);
      },
      submission.fileIds,
    );
  }
}
