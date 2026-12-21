import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgTemplateOutlet } from "@angular/common";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBookmarkPlus, lucideDownload, lucideFileText } from "@ng-icons/lucide";
import { type ChatAttachment, type ChatFile, type ChatMessage, type ChatQuestion, isActiveJobStatus, type Job } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { formatTime, t } from "../i18n/i18n";
import { SaveKnowledgeDialog } from "../knowledge/save-knowledge-dialog";
import { ChatStore } from "./chat-store";
import { LoginRequired } from "./login-required";
import { ChainLimit } from "./chain-limit";
import { fileKindLabel, formatSize, isPreviewImage } from "./composer-attachments";
import { PlanCard } from "./plan-card";
import { KnowledgeHintCard } from "./knowledge-hint-card";
import { QuestionCard } from "./question-card";
import { WorkSteps, workState, workSteps } from "./work-steps";
import { RichText } from "./rich-text";
import { Avatar } from "../ui/avatar";
import { Clock } from "../ui/clock";
import { ImageGallery, ImageViewerState } from "../ui/image-viewer";
import { Pill, type PillVariant } from "../ui/pill";
import { jobDuration, jobProgressText, jobStatusDisplay, jobTitle } from "./job-labels";

/** A piece of message text: text or @mention. */
export interface BodyPart {
  readonly text: string;
  readonly mention: boolean;
}

/** Splits a message text into text and @mentions (as on the server: `@` at the start of a word, handle characters). */
export function bodyParts(body: string): BodyPart[] {
  const parts: BodyPart[] = [];
  let last = 0;
  for (const match of body.matchAll(/(?<=^|\s)@[a-zA-Z0-9-]+/g)) {
    if (match.index > last) {
      parts.push({ text: body.slice(last, match.index), mention: false });
    }
    parts.push({ text: match[0], mention: true });
    last = match.index + match[0].length;
  }
  if (last < body.length) {
    parts.push({ text: body.slice(last), mention: false });
  }
  return parts;
}

/** Header line and full text of a task an agent assigned; `null` for all other messages. */
export interface Assignment {
  readonly lead: string;
  readonly instruction: string;
  readonly agentHandle: string;
}

/** Recognises the root message of an agent-to-agent task: it contains the job's task text. */
export function assignmentOf(
  message: Pick<ChatMessage, "kind" | "body" | "jobId">,
  job: Pick<Job, "id" | "instruction" | "agentHandle" | "coordinator"> | undefined,
): Assignment | null {
  const instruction = job?.instruction.trim() ?? "";
  if (job === undefined || message.kind !== "agent" || job.id !== message.jobId || instruction === "" || job.coordinator) {
    return null;
  }
  const at = message.body.indexOf(instruction);
  if (at === -1) {
    return null;
  }
  const lead = (message.body.slice(0, at) + message.body.slice(at + instruction.length)).trim().replace(/[\s:–-]+$/, "");
  return { lead, instruction, agentHandle: job.agentHandle };
}

/** Thread root for a message's job card: the job's thread, otherwise the message's thread. */
export function jobThreadRootId(message: ChatMessage, job: Job | undefined): string {
  return job?.threadRootMessageId ?? message.question?.threadId ?? message.threadId ?? message.id;
}

/**
 * A message in the chat. The presentation depends on the type (FR-CHAT-02): avatar, name, time and text with
 * @mentions as a pill; agents are marked. A task appears as a compact card that opens the thread.
 */
@Component({
  selector: "orca-chat-message",
  imports: [NgTemplateOutlet, ImageGallery, PlanCard, Avatar, Pill, RichText, NgIcon, LoginRequired, ChainLimit, QuestionCard, KnowledgeHintCard, WorkSteps, SaveKnowledgeDialog],
  providers: [provideIcons({ lucideBookmarkPlus, lucideDownload, lucideFileText })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- Images of the work's thread as small previews; a click opens the full-screen viewer right here (all images browsable). -->
    <ng-template #previewGallery let-images>
      <div class="job-previews" orcaImageGallery [attr.aria-label]="previewLabel(images.length)" role="group" data-testid="job-previews">
        @for (image of images; track image.id; let index = $index) {
          <a
            class="preview-link"
            [class.hidden]="index >= maxPreviews"
            [href]="imageUrl(image)"
            target="_blank"
            rel="noopener"
            [attr.data-viewer-image]="image.fileName"
            data-testid="job-preview-link"
          >
            @if (index < maxPreviews) {
              <img class="preview" [src]="imageUrl(image, previewWidth)" [alt]="image.fileName" loading="lazy" data-testid="job-preview" />
            }
          </a>
        }
        @if (images.length > maxPreviews) {
          <button type="button" class="more" (click)="openViewer(images, maxPreviews, $event)" data-testid="job-previews-more">+{{ images.length - maxPreviews }}</button>
        }
      </div>
    </ng-template>
    <article
      [class]="'message message--' + message().kind"
      [class.message--question]="question() !== null"
      [class.message--card-only]="cardOnly()"
      [attr.data-kind]="message().kind"
      data-testid="chat-message"
    >
      <orca-avatar [name]="authorLabel()" />
      <div class="content">
        <header>
          <strong>{{ authorLabel() }}</strong>
          @if (message().kind === "agent") {
            <orca-pill variant="info">{{ t("chat.message.agentBadge") }}</orca-pill>
          }
          <time [attr.datetime]="message().createdAt">{{ time() }}</time>
          @if (canSaveAsKnowledge()) {
            <button type="button" class="save-knowledge" [attr.title]="t('knowledge.save.menuTitle')" (click)="saveOpen.set(true)" data-testid="save-as-knowledge">
              <ng-icon name="lucideBookmarkPlus" size="14" aria-hidden="true" />{{ t("knowledge.save.menu") }}
            </button>
          }
        </header>
        @if (question(); as question) {
          <p class="question-heading" data-testid="question-heading">
            {{ t("chat.message.questionFrom") }} &#64;{{ askerHandle() }}@if (question.mirror && job(); as current) { · #{{ current.number }} {{ title(current) }}}
          </p>
        }
        @if (assignment(); as task) {
          @if (task.lead !== "") {
            <p class="lead" data-testid="assignment-lead">{{ task.lead }}</p>
          }
        } @else if (message().body !== "" && message().planId === null && message().knowledgeHint === null) {
          @if (plainKind()) {
            <p class="body">@for (part of parts(); track $index) {<span [class.mention]="part.mention">{{ part.text }}</span>}</p>
          } @else {
            <orca-rich-text class="body" [text]="message().body" [maxLines]="20" />
          }
        }
        @if (message().attachments.length > 0) {
          <div class="images" data-testid="chat-images">
          @for (image of message().attachments; track image.id) {
            <a class="image-link" [href]="imageUrl(image)" target="_blank" rel="noopener" [attr.data-viewer-image]="image.fileName" data-testid="chat-image-link">
              <img class="image" [src]="imageUrl(image, thumbWidth)" [alt]="message().body || image.fileName" loading="lazy" data-testid="chat-image" />
            </a>
          }
          </div>
        }
        @if (fileImages().length > 0) {
          <div class="file-images" [class.single]="fileImages().length === 1">
            @for (file of fileImages(); track $index) {
              <a class="image-link" [href]="fileUrl(file, false)" target="_blank" rel="noopener" [title]="file.fileName" [attr.data-viewer-image]="file.fileName" data-testid="chat-file-image-link">
                <img class="image" [src]="fileUrl(file, false)" [alt]="file.fileName" loading="lazy" data-testid="chat-file-image" />
              </a>
            }
          </div>
        }
        @if (fileDocs().length > 0) {
          <ul class="file-list" [attr.aria-label]="t('chat.message.attachedFiles')">
            @for (file of fileDocs(); track $index) {
              <li>
                @if (file.fileId !== null) {
                  <a class="file-chip" [href]="fileUrl(file, true)" [title]="t('chat.message.download', { path: file.path })" data-testid="chat-file">
                    <span class="file-kind">{{ kind(file) }}</span>
                    <span class="file-name">{{ file.fileName }}</span>
                    <small>{{ size(file.sizeBytes) }}</small>
                    <ng-icon name="lucideDownload" size="0.875rem" aria-hidden="true" />
                  </a>
                } @else {
                  <span class="file-chip gone" [title]="t('chat.message.fileDeletedTitle')" data-testid="chat-file">
                    <ng-icon name="lucideFileText" size="0.875rem" aria-hidden="true" />
                    <span class="file-name">{{ file.fileName }}</span>
                    <small>{{ t("chat.message.fileDeleted") }}</small>
                  </span>
                }
              </li>
            }
          </ul>
        }
        @if (message().knowledgeHint; as hint) {
          <orca-knowledge-hint-card [hint]="hint" />
        }
        @if (message().planId; as planId) {
          <orca-plan-card [planId]="planId" />
        }
        @if (question(); as question) {
          <orca-question-card [question]="question" [jobLabel]="questionJobLabel(question)" (openThread)="openThread.emit(threadRootId())" />
        }
        @if (message().jobId !== null && showJobCard() && answerJob() === undefined && !isQuestionMirror()) {
          <div
            class="job-card"
            [class.selected]="selected()"
            [attr.aria-current]="selected() ? 'true' : null"
            tabindex="-1"
            (click)="openThread.emit(threadRootId())"
            (keydown.enter)="openThread.emit(threadRootId())"
            data-testid="job-chip"
          >
            @let current = job();
            <span class="job-head">
              @if (current) {
                <orca-pill [variant]="variant(current)">{{ statusLabel(current) }}</orca-pill>
                <strong class="job-title">#{{ current.number }} {{ title(current) }}</strong>
                <span class="job-meta">&#64;{{ current.agentHandle }}@if (duration(current); as text) { · {{ text }}}</span>
              } @else {
                <strong class="job-title">{{ t("chat.message.task") }}</strong>
              }
              <button type="button" class="open" (click)="$event.stopPropagation(); openThread.emit(threadRootId())">{{ t("chat.message.open") }}</button>
            </span>
            @if (current) {
              @if (progress(current); as text) {
                <span class="job-progress" role="status" data-testid="job-progress">
                  <span class="working" aria-hidden="true"><i></i><i></i><i></i></span>
                  <span class="progress-text">{{ text }}</span>
                </span>
              }
              @if (current.waitingForLogin !== null) {
                <orca-login-required [job]="current" [workspaceId]="workspaceId()" />
              }
              <orca-chain-limit [job]="current" />
              @if (current.latestReply; as reply) {
                <span class="job-reply" data-testid="job-reply">
                  <strong class="reply-author">{{ current.agentName }}</strong>
                  <orca-rich-text class="reply-body" [text]="reply.body" [maxLines]="6" [expandable]="false" />
                </span>
              }
              @if (workRoot(); as work) {
                <orca-work-steps [work]="work" (open)="openThread.emit($event)" />
              }
            }
          </div>
          @if (previews(); as images) {
            <ng-container *ngTemplateOutlet="previewGallery; context: { $implicit: images }" />
          }
        }
        @if (assignment(); as task) {
          <details class="assignment" [open]="!showJobCard()" data-testid="assignment">
            <summary>{{ t("chat.message.fullTask") }} &#64;{{ task.agentHandle }}</summary>
            <orca-rich-text class="assignment-body" [text]="task.instruction" data-testid="assignment-body" />
          </details>
        }
      </div>
    </article>
    @if (answerJob(); as current) {
      <article class="message message--agent message--answer" data-kind="agent" [attr.data-status]="current.status" data-testid="coordinator-answer">
        <orca-avatar [name]="current.agentName" />
        <div class="content">
          <header>
            <strong>{{ current.agentName }}</strong>
            <orca-pill variant="info">{{ t("chat.message.agentBadge") }}</orca-pill>
            @if (current.latestReply; as reply) {
              <time [attr.datetime]="reply.createdAt">{{ timeOf(reply.createdAt) }}</time>
            }
            @if (failedLabel(current); as label) {
              <orca-pill [variant]="variant(current)">{{ label }}</orca-pill>
            } @else if (answerState(); as state) {
              <orca-pill [variant]="state.variant" data-testid="work-state">{{ state.label }}</orca-pill>
            }
            <button type="button" class="answer-open" [class.selected]="selected()" (click)="openThread.emit(threadRootId())" data-testid="coordinator-answer-open">
              {{ t("chat.message.history") }}
            </button>
          </header>
          @if (current.latestReply; as reply) {
            <orca-rich-text class="answer-body" [text]="reply.body" [maxLines]="40" data-testid="coordinator-answer-body" />
          }
          @if (answerProgress(current); as text) {
            <span class="job-progress" role="status" data-testid="job-progress">
              <span class="working" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="progress-text">{{ text }}</span>
            </span>
          }
          @if (current.waitingForLogin !== null) {
            <orca-login-required [job]="current" [workspaceId]="workspaceId()" />
          }
          <orca-chain-limit [job]="current" />
          @if (current.status === "failed" && current.error; as error) {
            <p class="answer-error">{{ error }}</p>
          }
          @if (workRoot(); as work) {
            <orca-work-steps [work]="work" (open)="openThread.emit($event)" />
          }
          @if (previews(); as images) {
            <ng-container *ngTemplateOutlet="previewGallery; context: { $implicit: images }" />
          }
          @if (reviewed(); as target) {
            <div class="review-actions" data-testid="review-actions">
              @if (target.changeSetStatus === "open" && !isActive(current)) {
                <button type="button" class="btn btn-primary" (click)="approveReviewed(target)" [disabled]="reviewBusy()" data-testid="review-approve">
                  {{ t("chat.message.approveAndMerge", { number: target.number }) }}
                </button>
              } @else if (reviewedLabel(target); as label) {
                <span class="review-state" data-testid="review-state">{{ t("chat.message.changeSetState", { number: target.number, label }) }}</span>
              }
              <button type="button" class="answer-open" (click)="openThread.emit(target.threadRootMessageId)" data-testid="review-open">{{ t("chat.message.openJob", { number: target.number }) }}</button>
              @if (reviewError(); as error) {
                <p class="answer-error" role="alert">{{ error }}</p>
              }
            </div>
          }
        </div>
      </article>
    }
    @if (saveOpen()) {
      <orca-save-knowledge-dialog
        [workspaceId]="workspaceId()"
        [projectId]="store.projectScope.projectId"
        [messageId]="message().id"
        [body]="message().body"
        (closed)="saveOpen.set(false)"
      />
    }
  `,
  styles: `
    .message--card-only > orca-avatar {
      visibility: hidden;
      block-size: 0;
    }
    .message--card-only > .content > :not(.job-card, .job-previews) {
      display: none;
    }
    .message {
      display: flex;
      gap: calc(var(--spacing) * 3);
      align-items: flex-start;
      padding-block: calc(var(--spacing) * 2);
    }
    .content {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 1);
      min-inline-size: 0;
      flex: 1;
      justify-items: start;
    }
    .message--system,
    .message--job_status {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .message--system .body {
      font-style: italic;
    }
    .message--question .content {
      padding: calc(var(--spacing) * 3);
      border-radius: var(--card-radius);
      background: var(--warning-bg);
      justify-items: start;
    }
    .question-heading {
      font-weight: 600;
      color: var(--warning-fg);
    }
    header {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      flex-wrap: wrap;
    }
    time {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .save-knowledge {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1);
      margin-inline-start: auto;
      padding: 0 calc(var(--spacing) * 1.5);
      border: 0;
      border-radius: var(--control-radius);
      background: none;
      color: var(--muted-foreground);
      font: inherit;
      font-size: var(--text-xs);
      cursor: pointer;
      opacity: 0;
    }
    .message:hover .save-knowledge,
    .save-knowledge:focus-visible {
      opacity: 1;
    }
    .save-knowledge:hover {
      color: var(--primary);
      background: var(--muted);
    }
    .body {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .image-link {
      display: block;
      margin-block-start: calc(var(--spacing) * 1);
    }
    .images {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .images .image {
      max-block-size: 12rem;
    }
    .image {
      display: block;
      max-inline-size: 100%;
      max-block-size: 24rem;
      object-fit: contain;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
    }
    .file-images {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
      gap: calc(var(--spacing) * 2);
      max-inline-size: 36rem;
      margin-block-start: calc(var(--spacing) * 1);
    }
    .file-images.single {
      grid-template-columns: minmax(0, auto);
      justify-content: start;
    }
    .file-images .image-link {
      margin: 0;
    }
    .file-images:not(.single) .image {
      inline-size: 100%;
      block-size: 9rem;
      object-fit: cover;
    }
    .file-list {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      margin: calc(var(--spacing) * 1) 0 0;
      padding: 0;
      list-style: none;
    }
    .file-chip {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      max-inline-size: 22rem;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2.5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--card);
      color: var(--foreground);
      font-size: var(--text-sm);
      text-decoration: none;
    }
    a.file-chip:hover {
      border-color: var(--ring);
    }
    .file-chip.gone {
      color: var(--muted-foreground);
      border-style: dashed;
    }
    .file-kind {
      padding: 0.1rem 0.35rem;
      border-radius: calc(var(--control-radius) - 2px);
      background: var(--accent);
      color: var(--accent-foreground);
      font-size: var(--text-xs);
      font-weight: 600;
    }
    .file-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .file-chip small {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      white-space: nowrap;
    }
    .body:empty {
      display: none;
    }
    .mention {
      padding: 0 0.3rem;
      border-radius: calc(var(--radius) / 2);
      background: var(--accent);
      color: var(--accent-foreground);
      font-weight: 500;
    }
    .job-card {
      display: grid;
      gap: calc(var(--spacing) * 2);
      inline-size: min(100%, 44rem);
      margin-block-start: calc(var(--spacing) * 1);
      padding: calc(var(--spacing) * 2.5) calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      color: var(--foreground);
      font: inherit;
      text-align: start;
      cursor: pointer;
      box-shadow: var(--shadow-xs);
    }
    .job-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 1) calc(var(--spacing) * 3);
      min-inline-size: 0;
    }
    .job-progress {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      min-inline-size: 0;
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .progress-text {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .working {
      display: inline-flex;
      flex: none;
      gap: 3px;
    }
    .working i {
      inline-size: 6px;
      block-size: 6px;
      border-radius: 50%;
      background: var(--primary);
      animation: orca-working 1.2s ease-in-out infinite;
    }
    .working i:nth-child(2) {
      animation-delay: 0.15s;
    }
    .working i:nth-child(3) {
      animation-delay: 0.3s;
    }
    @keyframes orca-working {
      0%,
      80%,
      100% {
        opacity: 0.25;
        transform: translateY(0);
      }
      40% {
        opacity: 1;
        transform: translateY(-2px);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .working i {
        animation: none;
        opacity: 0.6;
      }
    }
    .message--answer .content {
      gap: calc(var(--spacing) * 1.5);
    }
    .answer-body {
      inline-size: 100%;
    }
    .answer-open {
      margin-inline-start: auto;
      padding: 0;
      border: 0;
      background: none;
      color: var(--muted-foreground);
      font: inherit;
      font-size: var(--text-xs);
      cursor: pointer;
    }
    .answer-open:hover,
    .answer-open.selected {
      color: var(--primary);
    }
    .answer-error {
      color: var(--destructive, var(--muted-foreground));
      font-size: var(--text-sm);
    }
    .job-reply {
      display: grid;
      gap: calc(var(--spacing) * 0.5);
      padding-inline-start: calc(var(--spacing) * 3);
      border-inline-start: 2px solid var(--border);
      font-size: var(--text-sm);
    }
    .reply-author {
      font-weight: 600;
    }
    .reply-body {
      inline-size: 100%;
    }
    .body {
      inline-size: 100%;
    }
    .lead {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .assignment {
      inline-size: min(100%, 44rem);
      font-size: var(--text-sm);
    }
    .assignment summary {
      inline-size: fit-content;
      color: var(--muted-foreground);
      cursor: pointer;
    }
    .assignment summary:hover,
    .assignment[open] summary {
      color: var(--primary);
    }
    .assignment-body {
      margin-block-start: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
    }
    @media (max-width: 40rem) {
      .job-head {
        flex-wrap: wrap;
      }
      .job-title {
        white-space: normal;
        overflow-wrap: anywhere;
      }
    }
    .job-card:hover {
      border-color: var(--input);
    }
    .job-card.selected {
      border-color: var(--ring);
      box-shadow: 0 0 0 var(--focus-width) color-mix(in oklch, var(--ring) 30%, transparent);
    }
    .job-title {
      flex: 1 1 12rem;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .job-meta {
      flex: none;
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .job-previews {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      margin-block-start: calc(var(--spacing) * 2);
    }
    .preview-link {
      display: block;
      border-radius: var(--control-radius);
    }
    .preview-link.hidden {
      display: none;
    }
    .job-previews .more {
      inline-size: 4.5rem;
      block-size: 4.5rem;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--muted);
      color: var(--muted-foreground);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .preview {
      display: block;
      inline-size: 4.5rem;
      block-size: 4.5rem;
      object-fit: cover;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--muted);
      image-rendering: auto;
    }
    .preview-link:hover .preview {
      border-color: var(--input);
    }
    .review-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      margin-block-start: calc(var(--spacing) * 1);
    }
    .review-state {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .open {
      flex: none;
      margin-inline-start: auto;
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      cursor: pointer;
      color: var(--primary);
      font-size: var(--text-sm);
      white-space: nowrap;
    }
  `,
})
export class ChatMessageItem {
  protected readonly t = t;
  readonly message = input.required<ChatMessage>();
  /** The job for the message, if known; otherwise the chip only shows "Task". */
  readonly job = input<Job | undefined>(undefined);
  /** Is this message's thread currently open in the side panel? */
  readonly selected = input(false);
  /** Show the job card; in the same job's thread it leads nowhere and is omitted. */
  readonly showJobCard = input(true);
  /** Show images from the job's thread as a preview on the card (in the main channel; in the thread they are already there). */
  readonly showPreviews = input(true);
  /** Only the job card (a task root that just repeats the request right above it). */
  readonly cardOnly = input(false);
  /** Open the thread root (the job's triggering message). */
  readonly openThread = output<string>();

  protected readonly store = inject(ChatStore);
  private readonly viewer = inject(ImageViewerState);

  /** The "Save as knowledge" dialog is open. */
  protected readonly saveOpen = signal(false);
  /** People and agents write statements worth keeping; system lines, job status and tasks do not. */
  protected readonly canSaveAsKnowledge = computed(() => {
    const message = this.message();
    return (message.kind === "human" || message.kind === "agent") && message.body.trim() !== "" && message.planId === null && this.assignment() === null;
  });

  protected workspaceId(): string {
    return this.store.projectScope.workspaceId;
  }
  protected readonly maxPreviews = 4;

  /** Images from the job's thread, if there are any; otherwise `null`. */
  protected readonly previews = computed<readonly ChatAttachment[] | null>(() => {
    if (!this.showPreviews() || this.message().jobId === null) {
      return null;
    }
    const images = this.store.threadImages().get(this.threadRootId()) ?? [];
    return images.length === 0 ? null : images;
  });

  protected previewLabel(count: number): string {
    return count === 1 ? t("chat.message.openImageOne") : t("chat.message.openImageMany", { count });
  }

  /** Attached images still in the project files (as a preview). */
  protected readonly fileImages = computed(() => this.message().files.filter((file) => file.fileId !== null && isPreviewImage(file.mimeType)));
  /** All other attached files (as a chip with download). */
  protected readonly fileDocs = computed(() => this.message().files.filter((file) => file.fileId === null || !isPreviewImage(file.mimeType)));
  protected readonly size = formatSize;
  protected readonly kind = fileKindLabel;

  /** Address of an attached file in the project files; `download` forces downloading. */
  protected fileUrl(file: ChatFile, download: boolean): string {
    const { workspaceId, projectId } = this.store.projectScope;
    return `/api/workspaces/${workspaceId}/projects/${projectId}/files/${file.fileId ?? ""}/content${download ? "?download=1" : ""}`;
  }

  /** Address of the image bytes (`GET …/attachments/:id`) in this chat's project. */
  protected imageUrl(image: ChatAttachment, width?: number): string {
    const { workspaceId, projectId } = this.store.projectScope;
    const url = `/api/workspaces/${workspaceId}/projects/${projectId}/attachments/${image.id}`;
    return width === undefined ? url : `${url}?width=${String(width)}`;
  }

  /** Width of the smaller image the chat shows (the viewer loads the original). */
  protected readonly thumbWidth = 640;
  protected readonly previewWidth = 160;

  protected openViewer(images: readonly ChatAttachment[], index: number, event: Event): void {
    event.stopPropagation();
    this.viewer.open(
      images.map((image) => ({ src: this.imageUrl(image), name: image.fileName })),
      index,
    );
  }

  /** The agent's question, if the message is one (FR-CHAT-05). */
  protected question(): ChatQuestion | null {
    return this.message().question;
  }

  /** The asking agent: the job's handle, otherwise the message's display name. */
  protected askerHandle(): string {
    return this.job()?.agentHandle ?? this.message().authorName ?? t("chat.message.agentBadge");
  }

  /** The copy of a question in the main chat: it leads into the thread via the card and needs no job card. */
  protected readonly isQuestionMirror = computed(() => this.message().question?.mirror === true);

  /** "Open thread of #12" on the copy in the main chat; nothing in the thread. */
  protected questionJobLabel(question: ChatQuestion): string | null {
    if (!question.mirror) {
      return null;
    }
    const job = this.job();
    return job === undefined ? t("chat.message.openThread") : t("chat.message.openThreadOf", { number: job.number });
  }

  /**
   * Thread the card opens: the job's thread once the job is known. Notices such as "Change set is ready for approval"
   * appear in the main channel and only carry the job ID; without the job the card would open the empty thread of the
   * notice message, without change set and actions.
   */
  protected threadRootId(): string {
    return jobThreadRootId(this.message(), this.job());
  }

  private readonly clock = inject(Clock);

  /** System and status messages stay plain text; people and agents write Markdown. */
  protected readonly plainKind = computed(() => this.message().kind === "system" || this.message().kind === "job_status");

  /**
   * A task an agent (coordinator or \`request_job\`) assigned to another: the message contains the full task text. The
   * chat then only shows the header line ("Plan step …") and the job card; the task itself is collapsible and rendered
   * as Markdown.
   */
  protected readonly assignment = computed(() => assignmentOf(this.message(), this.job()));
  protected readonly parts = computed(() => bodyParts(this.message().body));

  protected statusLabel(job: Job): string {
    return this.workStateOf(job)?.label ?? jobStatusDisplay(job).label;
  }

  protected variant(job: Job): PillVariant {
    return this.workStateOf(job)?.variant ?? jobStatusDisplay(job).variant;
  }

  /** The state of the work's steps, on the card of the work's own job. */
  private workStateOf(job: Job): ReturnType<typeof workState> {
    return this.workRoot()?.id === job.id ? workState(job, workSteps(job, this.store.subTasks())) : undefined;
  }

  /** Pill on the coordinator's answer while its work's steps are still going on. */
  protected readonly answerState = computed(() => {
    const work = this.workRoot();
    return work === undefined ? undefined : workState(work, workSteps(work, this.store.subTasks()));
  });

  protected title(job: Job): string {
    return jobTitle(job);
  }

  protected progress(job: Job): string | undefined {
    return jobProgressText(job, this.clock.now());
  }

  protected duration(job: Job): string | undefined {
    return jobDuration(job, this.clock.now());
  }

  /**
   * The coordinator job whose answer appears directly in the chat under this message: a question to the coordinator
   * gets no job card but its answer as its own message (plans are shown by the plan card next to it).
   */
  protected readonly answerJob = computed<Job | undefined>(() => {
    const job = this.job();
    if (job === undefined || !job.coordinator || !this.showJobCard() || job.threadRootMessageId !== this.message().id) {
      return undefined;
    }
    return job;
  });

  /** The work this message starts (a task a human gave, in the main channel): its card shows the work's steps. */
  protected readonly workRoot = computed<Job | undefined>(() => {
    const job = this.job();
    return job !== undefined && this.showJobCard() && job.workJobId === null && job.threadRootMessageId === this.message().id ? job : undefined;
  });

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly reviewBusy = signal(false);
  protected readonly reviewError = signal<string | null>(null);

  /**
   * Approval via the coordinator: if this coordinator run reviews a job's change set, "Approve and merge" for exactly
   * that change set appears under its answer, so nobody has to look for the job panel.
   */
  protected readonly reviewed = computed<Job | undefined>(() => {
    const job = this.answerJob();
    const target = job?.reviewsJobId ?? null;
    return target === null ? undefined : this.store.jobById().get(target);
  });

  protected isActive(job: Job): boolean {
    return isActiveJobStatus(job.status);
  }

  /** State of the reviewed change set when it is not (or no longer) open. */
  protected reviewedLabel(job: Job): string | undefined {
    switch (job.changeSetStatus) {
      case null:
      case "open":
        return undefined;
      case "approved":
        return t("chat.message.reviewState.approved");
      case "merging":
        return t("chat.message.reviewState.merging");
      case "merged":
        return t("chat.message.reviewState.merged");
      case "partially_merged":
        return t("chat.message.reviewState.partiallyMerged");
      case "conflict":
        return t("chat.message.reviewState.conflict");
      case "failed":
        return t("chat.message.reviewState.mergeFailed");
      case "closed":
        return t("chat.message.reviewState.closed");
    }
  }

  protected approveReviewed(job: Job): void {
    const { workspaceId, projectId } = this.store.projectScope;
    this.reviewBusy.set(true);
    this.reviewError.set(null);
    this.api
      .approveChangeSet(workspaceId, projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.reviewBusy.set(false);
        },
        error: (error: unknown) => {
          this.reviewBusy.set(false);
          this.reviewError.set(apiErrorMessage(error, t("chat.message.approveFailed")));
        },
      });
  }

  /** Status while the coordinator is still working; nothing afterwards. */
  protected answerProgress(job: Job): string | undefined {
    if (!isActiveJobStatus(job.status)) {
      return undefined;
    }
    return this.progress(job) ?? t("chat.message.thinking");
  }

  /** Status pill only if the run was not successful. */
  protected failedLabel(job: Job): string | undefined {
    return job.status === "failed" || job.status === "cancelled" ? jobStatusDisplay(job).label : undefined;
  }

  protected timeOf(iso: string): string {
    return formatTime(iso);
  }

  protected authorLabel(): string {
    const message = this.message();
    switch (message.kind) {
      case "human":
        return message.authorName ?? t("chat.message.unknown");
      case "agent":
        return message.authorName ?? t("chat.message.agentBadge");
      case "job_status":
        return t("chat.message.task");
      case "system":
        return t("chat.message.system");
    }
  }

  protected time(): string {
    return formatTime(this.message().createdAt);
  }
}
