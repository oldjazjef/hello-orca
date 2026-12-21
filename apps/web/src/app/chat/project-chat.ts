import { afterNextRender, afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, signal, viewChild } from "@angular/core";
import type { ChatMessage, Job } from "@orca/protocol";
import { ActivatedRoute, Router } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideArchive, lucideGitFork, lucideMessageSquare, lucidePencil } from "@ng-icons/lucide";
import { apiErrorMessage } from "../api/error-message";
import { formatDate, t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { ProjectChats } from "./project-chats";
import { ChatComposer, type ChatUploader, type ComposerSubmission } from "./chat-composer";
import { WaitingBar } from "./waiting-bar";
import { ChatMessageItem, jobThreadRootId } from "./chat-message";
import { ChatStore } from "./chat-store";
import { isSettledQuestionCopy } from "./question-card";
import { ImageGallery } from "../ui/image-viewer";

/** Distance from the end in pixels below which the chat counts as "at the bottom" and follows along. */
const FOLLOW_THRESHOLD_PX = 48;

/** A message with the day separator placed before it if it was written on a different day than the previous one. */
export interface ChatEntry {
  readonly message: ChatMessage;
  readonly separator: string | null;
}

/** Label of a day: "Today", "Yesterday" or the date. */
export function dayLabel(iso: string, now: Date): string {
  const date = new Date(iso);
  const startOf = (value: Date): number => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(date)) / 86_400_000);
  if (days === 0) {
    return t("chat.main.today");
  }
  if (days === 1) {
    return t("chat.main.yesterday");
  }
  return formatDate(date, { weekday: "long", day: "numeric", month: "long", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** Messages with day separators. */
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
 * The main channel of a project (FR-CHAT-01) over the full height: the message list scrolls, the composer stays at the
 * bottom. New messages scroll along while you are at the bottom; otherwise the "New messages" hint appears. The
 * project page provides the state (`ChatStore`) so that chat, jobs and side panel share it.
 */
@Component({
  selector: "orca-project-chat",
  imports: [ChatMessageItem, ChatComposer, NgIcon, ImageGallery, WaitingBar],
  providers: [provideIcons({ lucideArchive, lucideGitFork, lucideMessageSquare, lucidePencil })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="chat" [attr.aria-label]="chatTitle()">
      <div class="chat-head" data-testid="chat-head">
        @if (renaming()) {
          <form class="rename" (submit)="saveTitle($event)">
            <label class="sr-only" for="chat-title-input">{{ t("chat.main.titleLabel") }}</label>
            <input id="chat-title-input" class="input input-sm" [value]="chatTitle()" maxlength="80" #titleInput data-testid="chat-title-input" />
            <button type="submit" class="btn btn-primary btn-sm" (click)="titleDraft.set(titleInput.value)">{{ t("chat.main.save") }}</button>
            <button type="button" class="btn btn-ghost btn-sm" (click)="renaming.set(false)">{{ t("chat.main.cancel") }}</button>
          </form>
        } @else {
          <ng-icon [name]="current()?.forkedFrom ? 'lucideGitFork' : 'lucideMessageSquare'" size="16" aria-hidden="true" />
          <h2 class="chat-title" data-testid="chat-title">{{ chatTitle() }}</h2>
          @if (forkOrigin(); as origin) {
            <span class="hint origin" data-testid="chat-origin">{{ t("chat.main.forkOf", { origin }) }}</span>
          }
          <span class="grow"></span>
          @if (store.chatId() !== null) {
            <button type="button" class="btn btn-ghost btn-sm" (click)="renaming.set(true)" data-testid="chat-rename">
              <ng-icon name="lucidePencil" size="14" aria-hidden="true" />{{ t("chat.main.rename") }}
            </button>
            <button type="button" class="btn btn-ghost btn-sm" (click)="archive()" data-testid="chat-archive">
              <ng-icon name="lucideArchive" size="14" aria-hidden="true" />{{ t("chat.main.archive") }}
            </button>
          }
        }
      </div>
      @if (chatError(); as message) {
        <p class="field-error chat-error" role="alert">{{ message }}</p>
      }
      <div class="scroller" #scroller (scroll)="onScroll()" tabindex="-1">
        <div class="inner" #inner>
          @if (store.loadError(); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          @if (store.nextCursor() !== null) {
            <button type="button" class="older" (click)="store.loadOlder()" [disabled]="store.loadingOlder()" data-testid="load-older">{{ t("chat.main.loadOlder") }}</button>
          }
          @if (visibleMessages().length === 0 && store.loadError() === null) {
            <p class="hint empty" data-testid="chat-empty">{{ t("chat.main.empty") }}</p>
          }
          <ol class="messages" orcaImageGallery data-testid="chat-messages" aria-live="polite" aria-relevant="additions">
            @for (entry of entries(); track entry.message.id) {
              @if (entry.separator; as label) {
                <li class="separator" role="separator"><span>{{ label }}</span></li>
              }
              <li class="entry" [class.inherited]="isInherited(entry.message)">
                <button
                  type="button"
                  class="fork-btn btn btn-ghost btn-sm"
                  [disabled]="forking()"
                  (click)="fork(entry.message)"
                  [title]="t('chat.main.forkTitle')"
                  data-testid="fork-message"
                >
                  <ng-icon name="lucideGitFork" size="14" aria-hidden="true" />{{ t("chat.main.fork") }}
                </button>
                <orca-chat-message
                  [message]="entry.message"
                  [job]="jobOf(entry.message.jobId)"
                  [selected]="isSelected(entry.message)"
                  [showPreviews]="isLatestCard(entry.message)"
                  (openThread)="store.openThread($event)"
                />
              </li>
              @if (entry.message.id === lastInheritedId()) {
                <li class="separator fork-line" role="separator" data-testid="fork-line"><span>{{ t("chat.main.forkLine") }}</span></li>
              }
            }
          </ol>
        </div>
      </div>
      @if (unseen()) {
        <button type="button" class="btn btn-primary btn-sm unseen" (click)="jumpToEnd()" data-testid="new-messages">{{ t("chat.main.newMessages") }}</button>
      }
      <div class="foot">
        <orca-waiting-bar />
        <orca-chat-composer
          inputId="chat-composer"
          [placeholder]="placeholder()"
          [candidates]="store.candidates()"
          [contextCandidates]="store.contextCandidates()"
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
    .chat-head {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      min-block-size: 2.75rem;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 6);
      border-block-end: var(--border-width) solid var(--border);
      color: var(--muted-foreground);
    }
    .chat-title {
      margin: 0;
      color: var(--foreground);
      font-size: var(--text-sm);
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .origin {
      font-size: var(--text-xs);
      white-space: nowrap;
    }
    .grow {
      flex: 1;
    }
    .chat-head .btn ng-icon {
      margin-inline-end: calc(var(--spacing) * 1);
    }
    .rename {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      flex: 1;
    }
    .rename input {
      flex: 1;
      max-inline-size: 24rem;
    }
    .chat-error {
      padding-inline: calc(var(--spacing) * 6);
    }
    .entry {
      position: relative;
    }
    .entry.inherited {
      opacity: 0.62;
    }
    .fork-btn {
      position: absolute;
      inset-block-start: calc(var(--spacing) * 1);
      inset-inline-end: 0;
      z-index: 1;
      display: none;
      gap: calc(var(--spacing) * 1);
      background: var(--card, var(--background));
      border: var(--border-width) solid var(--border);
      box-shadow: var(--shadow-sm);
    }
    .entry:hover .fork-btn,
    .fork-btn:focus-visible {
      display: inline-flex;
    }
    .fork-line {
      color: var(--primary);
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
  protected readonly t = t;
  protected readonly store = inject(ChatStore);
  protected readonly projectChats = inject(ProjectChats);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);
  private readonly composer = viewChild.required(ChatComposer);
  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>("scroller");
  private readonly inner = viewChild.required<ElementRef<HTMLElement>>("inner");

  readonly projectName = input("");

  /** The own chat being displayed; `undefined` in the main chat (or while the list loads). */
  protected readonly current = computed(() => {
    const chatId = this.store.chatId();
    return chatId === null ? undefined : this.projectChats.chats().find((chat) => chat.id === chatId);
  });
  protected readonly chatTitle = computed(() => (this.store.chatId() === null ? t("chat.main.mainChat") : (this.current()?.title ?? t("chat.main.chat"))));
  /** Where a fork comes from: "Main chat" or the title of the origin. */
  protected readonly forkOrigin = computed(() => {
    const origin = this.current()?.forkedFrom;
    if (origin === undefined || origin === null) {
      return null;
    }
    return origin.chatId === null
      ? t("chat.main.mainChat")
      : t("chat.main.quoted", { title: this.projectChats.chats().find((chat) => chat.id === origin.chatId)?.title ?? t("chat.main.aChat") });
  });
  /** The last inherited message of a fork; the divider follows it. */
  protected readonly lastInheritedId = computed(() => {
    const chatId = this.store.chatId();
    if (chatId === null) {
      return null;
    }
    let last: string | null = null;
    for (const message of this.visibleMessages()) {
      if (message.chatId !== chatId) {
        last = message.id;
      }
    }
    return last;
  });
  protected readonly renaming = signal(false);
  protected readonly titleDraft = signal("");
  protected readonly forking = signal(false);
  protected readonly chatError = signal<string | null>(null);

  /** The messages shown: copies of questions that are already answered or closed stay in their thread only. */
  protected readonly visibleMessages = computed(() => this.store.messages().filter((message) => !isSettledQuestionCopy(message)));
  protected readonly entries = computed(() => withSeparators(this.visibleMessages(), new Date()));
  /** Per job the newest message in the main channel: only its card shows the image preview, so it does not appear twice. */
  private readonly latestCardByJob = computed(() => {
    const latest = new Map<string, string>();
    for (const message of this.visibleMessages()) {
      if (message.jobId !== null) {
        latest.set(message.jobId, message.id);
      }
    }
    return latest;
  });
  protected readonly placeholder = computed(() => {
    const name = this.projectName();
    return name === "" ? t("chat.main.placeholder") : t("chat.main.placeholderProject", { name });
  });
  /** Whether the chat follows along (the user is at the bottom). */
  private readonly following = signal(true);
  protected readonly unseen = signal(false);
  private lastNewest: string | null = null;

  constructor() {
    // If the content grows later (plan cards load asynchronously), the chat keeps following while you are at the bottom.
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
    // After rendering, jump to the end while the user is at the bottom; otherwise show the hint.
    afterRenderEffect(() => {
      const newest = this.visibleMessages().at(-1)?.id ?? null;
      const element = this.scroller().nativeElement;
      if (this.following() || this.lastNewest === null) {
        element.scrollTop = element.scrollHeight;
      } else if (newest !== this.lastNewest) {
        // Only a new last message counts; older messages loaded later appear at the top.
        this.unseen.set(true);
      }
      this.lastNewest = newest;
    });
  }

  protected isInherited(message: ChatMessage): boolean {
    return message.chatId !== this.store.chatId();
  }

  /** New chat with the history up to this message; opens it right away. */
  protected fork(message: ChatMessage): void {
    this.chatError.set(null);
    this.forking.set(true);
    this.projectChats.fork(this.store.chatId(), message.id)?.subscribe({
      next: (chat) => {
        this.forking.set(false);
        this.openChat(chat.id);
      },
      error: (error: unknown) => {
        this.forking.set(false);
        this.chatError.set(apiErrorMessage(error, t("chat.main.forkFailed")));
      },
    });
  }

  protected saveTitle(event: Event): void {
    event.preventDefault();
    const chatId = this.store.chatId();
    const title = this.titleDraft().trim();
    if (chatId === null || title === "") {
      this.renaming.set(false);
      return;
    }
    this.projectChats.rename(chatId, title)?.subscribe({
      next: () => {
        this.renaming.set(false);
      },
      error: (error: unknown) => {
        this.chatError.set(apiErrorMessage(error, t("chat.main.renameFailed")));
      },
    });
  }

  /** Archives the chat and switches to the main chat; the history stays saved. */
  protected archive(): void {
    const chatId = this.store.chatId();
    if (chatId === null) {
      return;
    }
    this.projectChats.archive(chatId)?.subscribe({
      next: () => {
        this.openChat(null);
      },
      error: (error: unknown) => {
        this.chatError.set(apiErrorMessage(error, t("chat.main.archiveFailed")));
      },
    });
  }

  private openChat(chatId: string | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { chat: chatId, job: null }, queryParamsHandling: "merge" });
  }

  protected jobOf(jobId: string | null): Job | undefined {
    return jobId === null ? undefined : this.store.jobById().get(jobId);
  }

  protected isLatestCard(message: ChatMessage): boolean {
    return message.jobId !== null && this.latestCardByJob().get(message.jobId) === message.id;
  }

  /** Does the message belong to the thread that is open in the side panel? */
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
