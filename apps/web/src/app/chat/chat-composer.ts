import { ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, output, signal, viewChild } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBookmark, lucideFileText, lucideLayoutDashboard, lucidePaperclip, lucideWorkflow, lucideX } from "@ng-icons/lucide";
import { type ContextMentionCandidate, type ContextMentionKind, extractMentionHandles, type MentionCandidate, MESSAGE_FILES_MAX, type ProjectFile } from "@orca/protocol";
import type { Observable, Subscription } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Avatar } from "../ui/avatar";
import { Pill, type PillVariant } from "../ui/pill";
import { formatSize, isPreviewImage, type PendingAttachment, pastedFiles, roomFor, uploadNameOf } from "./composer-attachments";
import { JOB_STATUS_LABELS } from "./job-labels";
import { activeMention, insertSuggestion, jobTargetsIn, type Suggestion, suggestionKey, suggestionsFor, suggestionToken } from "./mention-autocomplete";

const CONTEXT_LABEL_KEYS = { ref: "chat.composer.context.ref", board: "chat.composer.context.board", job: "chat.composer.context.job" } as const;
const CONTEXT_HINT_KEYS = { ref: "chat.composer.context.refHint", board: "chat.composer.context.boardHint", job: "chat.composer.context.jobHint" } as const;

/** Uploads a file for a message (into the project files) and returns it with its ID. */
export type ChatUploader = (name: string, content: Blob) => Observable<ProjectFile>;

/** What the composer delivers on send: the text and the IDs of the fully uploaded files. */
export interface ComposerSubmission {
  readonly body: string;
  readonly fileIds: readonly string[];
}

/**
 * Input for chat messages. Enter sends, Shift+Enter inserts a new line. When you type `@`, the component suggests
 * the project's people, teams and agents, and `@ref:`, `@board:`, `@job:` for references, boards and jobs (arrow keys,
 * Enter or Tab accept).
 *
 * With `uploader` it also accepts files: images from the clipboard (Ctrl+V), by drag and drop, or via the "Attach
 * file" button. Each file is uploaded immediately and appears as a preview; the IDs are sent.
 */
@Component({
  selector: "orca-chat-composer",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Pill, NgIcon],
  providers: [provideIcons({ lucidePaperclip, lucideX, lucideFileText, lucideBookmark, lucideLayoutDashboard, lucideWorkflow })],
  template: `
    <div class="composer">
      @if (suggestions().length > 0) {
        <ul class="suggestions" role="listbox" [attr.aria-label]="t('chat.composer.mentionSuggestions')" data-testid="mention-suggestions">
          @for (item of suggestions(); track suggestionKey(item); let index = $index) {
            <li
              role="option"
              [attr.aria-selected]="index === activeIndex()"
              [class.active]="index === activeIndex()"
              [attr.data-handle]="token(item)"
              [attr.data-type]="item.type"
              (mousedown)="$event.preventDefault(); choose(item)"
            >
              @switch (item.type) {
                @case ("mention") {
                  <orca-avatar [name]="item.candidate.label" size="sm" />
                  <strong>&#64;{{ item.candidate.handle }}</strong>
                  <orca-pill [variant]="kindVariant(item.candidate)" [attr.data-kind]="item.candidate.kind" data-testid="mention-kind">{{ kindLabel(item.candidate) }}</orca-pill>
                  <span class="label">{{ item.candidate.label }}</span>
                  @if (item.candidate.detail !== null) {
                    <small class="detail">{{ item.candidate.detail }}</small>
                  }
                }
                @case ("category") {
                  <span class="context-icon" aria-hidden="true"><ng-icon [name]="contextIcon(item.kind)" size="1rem" /></span>
                  <strong>&#64;{{ item.kind }}:</strong>
                  <span class="label">{{ categoryLabel(item.kind) }}</span>
                  <small class="detail">{{ categoryCount(item.kind) }}</small>
                }
                @case ("context") {
                  <span class="context-icon" aria-hidden="true"><ng-icon [name]="contextIcon(item.candidate.kind)" size="1rem" /></span>
                  <strong>&#64;{{ token(item) }}</strong>
                  <orca-pill [variant]="contextVariant(item.candidate.kind)" [attr.data-kind]="item.candidate.kind" data-testid="mention-kind">{{ contextKindLabel(item.candidate.kind) }}</orca-pill>
                  <span class="label">{{ item.candidate.label }}</span>
                  @if (contextDetail(item.candidate); as detail) {
                    <small class="detail">{{ detail }}</small>
                  }
                }
              }
            </li>
          }
        </ul>
      }
      <div
        class="card-box"
        [class.dragging]="dragging()"
        (dragover)="onDragOver($event)"
        (dragleave)="dragging.set(false)"
        (drop)="onDrop($event)"
        data-testid="composer-box"
      >
        @if (attachments().length > 0) {
          <ul class="attachments" [attr.aria-label]="t('chat.composer.attachments')" data-testid="composer-attachments">
            @for (item of attachments(); track item.key) {
              <li class="attachment" [attr.data-state]="item.state" [class.has-preview]="item.previewUrl !== null" data-testid="composer-attachment">
                @if (item.previewUrl; as url) {
                  <img [src]="url" [alt]="item.name" />
                } @else {
                  <ng-icon name="lucideFileText" size="1.25rem" aria-hidden="true" />
                }
                <span class="meta">
                  <span class="name" [title]="item.name">{{ item.name }}</span>
                  <small>
                    @switch (item.state) {
                      @case ("uploading") { {{ t("chat.composer.uploading") }} }
                      @case ("error") { {{ item.error }} }
                      @default { {{ size(item.sizeBytes) }} }
                    }
                  </small>
                </span>
                <button type="button" class="remove" [attr.aria-label]="t('chat.composer.removeAttachment', { name: item.name })" (click)="remove(item.key)" data-testid="composer-attachment-remove">
                  <ng-icon name="lucideX" size="0.875rem" aria-hidden="true" />
                </button>
                @if (item.state === "uploading") {
                  <span class="progress" aria-hidden="true"></span>
                }
              </li>
            }
          </ul>
        }
        <label class="sr-only" [attr.for]="inputId()">{{ placeholderText() }}</label>
        <textarea
          #input
          [attr.id]="inputId()"
          rows="2"
          [value]="text()"
          [disabled]="disabled()"
          [placeholder]="placeholderText()"
          (input)="onInput(input)"
          (click)="onCaret(input)"
          (keyup)="onCaret(input)"
          (keydown)="onKeydown($event, input)"
          (paste)="onPaste($event)"
          (focus)="focused.emit()"
          data-testid="composer-input"
        ></textarea>
        @if (jobTargets().length > 0) {
          <p class="hint job-hint" data-testid="composer-job-hint">
            @if (startsJobs()) {
              {{ t("chat.composer.startsTask", { handles: handlesText() }) }}
            } @else {
              {{ t("chat.composer.taskMainChannelOnly") }}
            }
          </p>
        }
        @if (notice(); as text) {
          <p class="hint notice" role="status" data-testid="composer-notice">{{ text }}</p>
        }
        <div class="toolbar">
          @if (uploader() !== null) {
            <input #picker type="file" multiple hidden (change)="onPicked(picker)" data-testid="composer-file-input" />
            <button
              type="button"
              class="btn btn-ghost btn-sm attach"
              (click)="picker.click()"
              [disabled]="disabled() || attachments().length >= maxFiles"
              [title]="t('chat.composer.attachTitle')"
              data-testid="composer-attach"
            >
              <ng-icon name="lucidePaperclip" size="1rem" aria-hidden="true" />
              <span class="attach-label">{{ t("chat.composer.attachLabel") }}</span>
            </button>
          }
          <button type="button" class="btn btn-ghost btn-sm" (click)="insertAt(input)" [disabled]="disabled()" data-testid="composer-mention">&#64; {{ t("chat.composer.mention") }}</button>
          <span class="hint" [hidden]="compact()">{{ t("chat.composer.keyboardHint") }}</span>
          <button type="button" class="btn btn-primary btn-sm send" [disabled]="!canSend()" (click)="submit()" data-testid="composer-send">{{ t("chat.composer.send") }}</button>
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
    .card-box.dragging {
      border-color: var(--ring);
      border-style: dashed;
      background: color-mix(in oklch, var(--ring) 8%, var(--field));
    }
    .attachments {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 3) 0;
      list-style: none;
    }
    .attachment {
      position: relative;
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      max-inline-size: 16rem;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2);
      padding-inline-end: calc(var(--spacing) * 7);
      overflow: hidden;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--card);
      font-size: var(--text-sm);
    }
    .attachment img {
      inline-size: 2.75rem;
      block-size: 2.75rem;
      object-fit: cover;
      border-radius: calc(var(--control-radius) - 2px);
      flex: none;
    }
    .attachment ng-icon {
      flex: none;
      color: var(--muted-foreground);
    }
    .attachment[data-state="error"] {
      border-color: var(--destructive);
    }
    .attachment[data-state="error"] small {
      color: var(--destructive);
    }
    .attachment[data-state="uploading"] img {
      opacity: 0.55;
    }
    .meta {
      display: grid;
      min-inline-size: 0;
    }
    .name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .meta small {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .remove {
      position: absolute;
      inset-block-start: calc(var(--spacing) * 1);
      inset-inline-end: calc(var(--spacing) * 1);
      display: grid;
      place-items: center;
      inline-size: 1.25rem;
      block-size: 1.25rem;
      padding: 0;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: var(--muted-foreground);
      cursor: pointer;
    }
    .remove:hover {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    .progress {
      position: absolute;
      inset-inline: 0;
      inset-block-end: 0;
      block-size: 2px;
      background: linear-gradient(90deg, transparent, var(--ring), transparent);
      background-size: 50% 100%;
      background-repeat: no-repeat;
      animation: orca-upload 1.1s linear infinite;
    }
    @keyframes orca-upload {
      from {
        background-position: -50% 0;
      }
      to {
        background-position: 150% 0;
      }
    }
    .notice {
      padding-inline: calc(var(--spacing) * 4);
    }
    .attach {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1);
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
      .toolbar .hint,
      .attach-label {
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
    .context-icon {
      display: inline-grid;
      place-items: center;
      inline-size: 1.5rem;
      block-size: 1.5rem;
      border-radius: 999px;
      background: var(--muted);
      color: var(--muted-foreground);
      flex: none;
    }
  `,
})
export class ChatComposer {
  protected readonly t = t;
  /** Identifier for the label (unique when several composers are on one page). */
  readonly inputId = input.required<string>();
  readonly candidates = input<readonly MentionCandidate[]>([]);
  /** References, boards and jobs for `@ref:`, `@board:`, `@job:`. */
  readonly contextCandidates = input<readonly ContextMentionCandidate[]>([]);
  readonly disabled = input(false);
  /** In the main channel an @mention of an agent or team triggers a task; in a thread it does not. */
  readonly startsJobs = input(true);
  /** Overrides the default placeholder. */
  readonly placeholder = input<string | null>(null);
  protected readonly placeholderText = computed(() => this.placeholder() ?? t("chat.composer.placeholder"));
  /** Narrow layout (side panel): without the keyboard hint. */
  readonly compact = input(false);

  /** Uploads attached files; without it the field accepts no files. */
  readonly uploader = input<ChatUploader | null>(null);

  readonly submitted = output<ComposerSubmission>();
  readonly focused = output();

  protected readonly text = signal("");
  protected readonly attachments = signal<readonly PendingAttachment[]>([]);
  protected readonly dragging = signal(false);
  protected readonly notice = signal<string | null>(null);
  protected readonly maxFiles = MESSAGE_FILES_MAX;
  protected readonly size = formatSize;
  private nextKey = 0;
  private readonly uploads = new Map<number, Subscription>();
  protected readonly canSend = computed(() => {
    const items = this.attachments();
    if (this.disabled() || items.some((item) => item.state !== "ready")) {
      return false;
    }
    return this.text().trim() !== "" || items.length > 0;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.dropAll();
    });
  }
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
    return suggestionsFor(mention, this.candidates(), this.contextCandidates());
  });
  protected readonly suggestionKey = suggestionKey;
  protected readonly token = suggestionToken;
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
        const suggestion = list[this.activeIndex()] ?? list[0];
        if (suggestion !== undefined) {
          event.preventDefault();
          this.choose(suggestion, element);
        }
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      this.submit();
    }
  }

  /** Replaces the open @mention with the chosen suggestion; a category (`@ref:`) keeps the list open for the next step. */
  choose(suggestion: Suggestion, element?: HTMLTextAreaElement): void {
    const mention = this.active();
    if (mention === undefined) {
      return;
    }
    const next = insertSuggestion(this.text(), this.caret(), mention, suggestion);
    this.text.set(next.text);
    this.caret.set(next.caret);
    this.activeIndex.set(0);
    const target = element ?? this.input().nativeElement;
    target.value = next.text;
    target.setSelectionRange(next.caret, next.caret);
    target.focus();
  }

  submit(): void {
    if (!this.canSend()) {
      if (this.attachments().some((item) => item.state === "error")) {
        this.notice.set(t("chat.composer.removeFailed"));
      }
      return;
    }
    const fileIds = this.attachments().flatMap((item) => (item.file === null ? [] : [item.file.id]));
    this.submitted.emit({ body: this.text().trim(), fileIds });
  }

  /** Accepts files (paste, drag, pick) and uploads them immediately. */
  addFiles(files: readonly File[], pasted: boolean): void {
    const uploader = this.uploader();
    if (uploader === null || files.length === 0 || this.disabled()) {
      return;
    }
    const room = roomFor(this.attachments().length, files.length);
    this.notice.set(room < files.length ? t("chat.composer.maxFiles", { max: MESSAGE_FILES_MAX }) : null);
    const now = new Date();
    for (const file of files.slice(0, room)) {
      const key = this.nextKey++;
      const name = uploadNameOf(file, pasted, now);
      const item: PendingAttachment = {
        key,
        name,
        sizeBytes: file.size,
        mimeType: file.type,
        previewUrl: isPreviewImage(file.type) ? URL.createObjectURL(file) : null,
        state: "uploading",
        file: null,
        error: null,
      };
      this.attachments.update((items) => [...items, item]);
      const subscription = uploader(name, file).subscribe({
        next: (stored) => {
          this.patch(key, { state: "ready", file: stored });
        },
        error: (error: unknown) => {
          this.patch(key, { state: "error", error: apiErrorMessage(error, t("chat.composer.uploadFailed")) });
        },
      });
      // Uploads that completed synchronously (tests) need no entry.
      if (!subscription.closed) {
        this.uploads.set(key, subscription);
        subscription.add(() => this.uploads.delete(key));
      }
    }
  }

  /** Removes an attachment before sending (cancels an upload in progress). */
  remove(key: number): void {
    this.uploads.get(key)?.unsubscribe();
    const item = this.attachments().find((entry) => entry.key === key);
    if (item?.previewUrl != null) {
      URL.revokeObjectURL(item.previewUrl);
    }
    this.attachments.update((items) => items.filter((entry) => entry.key !== key));
    this.notice.set(null);
  }

  protected onPaste(event: ClipboardEvent): void {
    const files = pastedFiles(event.clipboardData);
    if (files.length > 0 && this.uploader() !== null) {
      event.preventDefault();
      this.addFiles(files, true);
    }
  }

  protected onDragOver(event: DragEvent): void {
    if (this.uploader() === null || !(event.dataTransfer?.types.includes("Files") ?? false)) {
      return;
    }
    event.preventDefault();
    this.dragging.set(true);
  }

  protected onDrop(event: DragEvent): void {
    this.dragging.set(false);
    const files = event.dataTransfer?.files;
    if (this.uploader() === null || files === undefined || files.length === 0) {
      return;
    }
    event.preventDefault();
    this.addFiles(Array.from(files), false);
  }

  protected onPicked(picker: HTMLInputElement): void {
    this.addFiles(Array.from(picker.files ?? []), false);
    picker.value = "";
  }

  private patch(key: number, change: Partial<PendingAttachment>): void {
    this.attachments.update((items) => items.map((item) => (item.key === key ? { ...item, ...change } : item)));
  }

  private dropAll(): void {
    for (const subscription of this.uploads.values()) {
      subscription.unsubscribe();
    }
    this.uploads.clear();
    for (const item of this.attachments()) {
      if (item.previewUrl !== null) {
        URL.revokeObjectURL(item.previewUrl);
      }
    }
    this.attachments.set([]);
    this.notice.set(null);
  }

  /** Clears the field after the message has been saved. */
  clear(): void {
    this.dropAll();
    this.text.set("");
    this.caret.set(0);
    this.dismissed.set(false);
    this.input().nativeElement.value = "";
  }

  /** Inserts an `@` at the cursor position, which opens the suggestions. */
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
        return t("chat.composer.kind.user");
      case "team":
        return t("chat.composer.kind.team");
      case "agent":
        return t("chat.composer.kind.agent");
    }
  }

  protected contextIcon(kind: ContextMentionKind): string {
    switch (kind) {
      case "ref":
        return "lucideBookmark";
      case "board":
        return "lucideLayoutDashboard";
      case "job":
        return "lucideWorkflow";
    }
  }

  protected contextVariant(kind: ContextMentionKind): PillVariant {
    switch (kind) {
      case "ref":
        return "purple";
      case "board":
        return "warning";
      case "job":
        return "info";
    }
  }

  protected contextKindLabel(kind: ContextMentionKind): string {
    return t(CONTEXT_LABEL_KEYS[kind]);
  }

  /** "Reference", "Board", "Job" with what the category lists. */
  protected categoryLabel(kind: ContextMentionKind): string {
    return t(CONTEXT_HINT_KEYS[kind]);
  }

  protected categoryCount(kind: ContextMentionKind): string {
    const count = this.contextCandidates().filter((candidate) => candidate.kind === kind).length;
    return t("chat.composer.context.count", { count });
  }

  /** Detail of a reference, board or job in the active language. */
  protected contextDetail(candidate: ContextMentionCandidate): string | null {
    switch (candidate.kind) {
      case "ref":
        return candidate.referenceKind === null ? null : t(`references.kinds.${candidate.referenceKind}`);
      case "board":
        return candidate.elementCount === null ? null : t("chat.composer.context.elements", { count: candidate.elementCount });
      case "job":
        return [candidate.detail, candidate.jobStatus === null ? null : JOB_STATUS_LABELS[candidate.jobStatus]].filter((part) => part !== null).join(" · ");
    }
  }
}
