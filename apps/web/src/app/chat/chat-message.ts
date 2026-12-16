import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideDownload, lucideFileText } from "@ng-icons/lucide";
import { type ChatAttachment, type ChatFile, type ChatMessage, type ChatQuestion, isActiveJobStatus, type Job } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { ChatStore } from "./chat-store";
import { LoginRequired } from "./login-required";
import { fileKindLabel, formatSize, isPreviewImage } from "./composer-attachments";
import { PlanCard } from "./plan-card";
import { QuestionCard } from "./question-card";
import { RichText } from "./rich-text";
import { Avatar } from "../ui/avatar";
import { Clock } from "../ui/clock";
import { Pill, type PillVariant } from "../ui/pill";
import { jobDuration, jobProgressText, jobStatusDisplay, jobTitle } from "./job-labels";

/** Ein Stück Nachrichtentext: Text oder @mention. */
export interface BodyPart {
  readonly text: string;
  readonly mention: boolean;
}

/** Zerlegt einen Nachrichtentext in Text und @mentions (wie im Server: `@` am Wortanfang, Handle-Zeichen). */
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

/** Kopfzeile und voller Text eines Auftrags, den ein Agent vergeben hat; `null` für alle anderen Nachrichten. */
export interface Assignment {
  readonly lead: string;
  readonly instruction: string;
  readonly agentHandle: string;
}

/** Erkennt die Wurzelnachricht eines Auftrags von Agent zu Agent: Sie enthält den Auftragstext des Jobs. */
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

/** Thread-Wurzel zur Job-Karte einer Nachricht: der Thread des Jobs, sonst der Thread der Nachricht. */
export function jobThreadRootId(message: ChatMessage, job: Job | undefined): string {
  return job?.threadRootMessageId ?? message.question?.threadId ?? message.threadId ?? message.id;
}

/**
 * Eine Nachricht im Chat. Die Darstellung richtet sich nach dem Typ (FR-CHAT-02): Avatar, Name, Zeit und Text mit
 * @mentions als Pille; Agents sind markiert. Ein Auftrag erscheint als kompakte Karte, die den Thread öffnet.
 */
@Component({
  selector: "orca-chat-message",
  imports: [PlanCard, Avatar, Pill, RichText, NgIcon, LoginRequired, QuestionCard],
  providers: [provideIcons({ lucideDownload, lucideFileText })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article
      [class]="'message message--' + message().kind"
      [class.message--question]="question() !== null"
      [attr.data-kind]="message().kind"
      data-testid="chat-message"
    >
      <orca-avatar [name]="authorLabel()" />
      <div class="content">
        <header>
          <strong>{{ authorLabel() }}</strong>
          @if (message().kind === "agent") {
            <orca-pill variant="info">Agent</orca-pill>
          }
          <time [attr.datetime]="message().createdAt">{{ time() }}</time>
        </header>
        @if (question(); as question) {
          <p class="question-heading" data-testid="question-heading">
            Frage von &#64;{{ askerHandle() }}@if (question.mirror && job(); as current) { · #{{ current.number }} {{ title(current) }}}
          </p>
        }
        @if (assignment(); as task) {
          @if (task.lead !== "") {
            <p class="lead" data-testid="assignment-lead">{{ task.lead }}</p>
          }
        } @else if (message().body !== "" && message().planId === null) {
          @if (plainKind()) {
            <p class="body">@for (part of parts(); track $index) {<span [class.mention]="part.mention">{{ part.text }}</span>}</p>
          } @else {
            <orca-rich-text class="body" [text]="message().body" [maxLines]="20" />
          }
        }
        @for (image of message().attachments; track image.id) {
          <a class="image-link" [href]="imageUrl(image)" target="_blank" rel="noopener" data-testid="chat-image-link">
            <img class="image" [src]="imageUrl(image)" [alt]="message().body || image.fileName" loading="lazy" data-testid="chat-image" />
          </a>
        }
        @if (fileImages().length > 0) {
          <div class="file-images" [class.single]="fileImages().length === 1">
            @for (file of fileImages(); track $index) {
              <a class="image-link" [href]="fileUrl(file, false)" target="_blank" rel="noopener" [title]="file.fileName" data-testid="chat-file-image-link">
                <img class="image" [src]="fileUrl(file, false)" [alt]="file.fileName" loading="lazy" data-testid="chat-file-image" />
              </a>
            }
          </div>
        }
        @if (fileDocs().length > 0) {
          <ul class="file-list" aria-label="Angehängte Dateien">
            @for (file of fileDocs(); track $index) {
              <li>
                @if (file.fileId !== null) {
                  <a class="file-chip" [href]="fileUrl(file, true)" [title]="'Herunterladen: ' + file.path" data-testid="chat-file">
                    <span class="file-kind">{{ kind(file) }}</span>
                    <span class="file-name">{{ file.fileName }}</span>
                    <small>{{ size(file.sizeBytes) }}</small>
                    <ng-icon name="lucideDownload" size="0.875rem" aria-hidden="true" />
                  </a>
                } @else {
                  <span class="file-chip gone" title="Die Datei wurde aus der Ablage gelöscht." data-testid="chat-file">
                    <ng-icon name="lucideFileText" size="0.875rem" aria-hidden="true" />
                    <span class="file-name">{{ file.fileName }}</span>
                    <small>gelöscht</small>
                  </span>
                }
              </li>
            }
          </ul>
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
                <strong class="job-title">Auftrag</strong>
              }
              <button type="button" class="open" (click)="$event.stopPropagation(); openThread.emit(threadRootId())">Öffnen ›</button>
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
              @if (current.latestReply; as reply) {
                <span class="job-reply" data-testid="job-reply">
                  <strong class="reply-author">{{ current.agentName }}</strong>
                  <orca-rich-text class="reply-body" [text]="reply.body" [maxLines]="6" [expandable]="false" />
                </span>
              }
            }
          </div>
          @if (previews(); as images) {
            <button
              type="button"
              class="job-previews"
              (click)="openThread.emit(threadRootId())"
              [attr.aria-label]="previewLabel(images.length)"
              data-testid="job-previews"
            >
              @for (image of images.slice(0, maxPreviews); track image.id) {
                <img class="preview" [src]="imageUrl(image)" [alt]="image.fileName" loading="lazy" data-testid="job-preview" />
              }
              @if (images.length > maxPreviews) {
                <span class="more" data-testid="job-previews-more">+{{ images.length - maxPreviews }}</span>
              }
            </button>
          }
        }
        @if (assignment(); as task) {
          <details class="assignment" [open]="!showJobCard()" data-testid="assignment">
            <summary>Ganzer Auftrag an &#64;{{ task.agentHandle }}</summary>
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
            <orca-pill variant="info">Agent</orca-pill>
            @if (current.latestReply; as reply) {
              <time [attr.datetime]="reply.createdAt">{{ timeOf(reply.createdAt) }}</time>
            }
            @if (failedLabel(current); as label) {
              <orca-pill [variant]="variant(current)">{{ label }}</orca-pill>
            }
            <button type="button" class="answer-open" [class.selected]="selected()" (click)="openThread.emit(threadRootId())" data-testid="coordinator-answer-open">
              Verlauf ›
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
          @if (current.status === "failed" && current.error; as error) {
            <p class="answer-error">{{ error }}</p>
          }
          @if (reviewed(); as target) {
            <div class="review-actions" data-testid="review-actions">
              @if (target.changeSetStatus === "open" && !isActive(current)) {
                <button type="button" class="btn btn-primary" (click)="approveReviewed(target)" [disabled]="reviewBusy()" data-testid="review-approve">
                  Freigeben und mergen #{{ target.number }}
                </button>
              } @else if (reviewedLabel(target); as label) {
                <span class="review-state" data-testid="review-state">Change Set #{{ target.number }}: {{ label }}</span>
              }
              <button type="button" class="answer-open" (click)="openThread.emit(target.threadRootMessageId)" data-testid="review-open">Job #{{ target.number }} ›</button>
              @if (reviewError(); as error) {
                <p class="answer-error" role="alert">{{ error }}</p>
              }
            </div>
          }
        </div>
      </article>
    }
  `,
  styles: `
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
    .body {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .image-link {
      display: block;
      margin-block-start: calc(var(--spacing) * 1);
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
      align-items: center;
      gap: calc(var(--spacing) * 3);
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
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--muted-foreground);
      font: inherit;
      font-size: var(--text-sm);
      cursor: pointer;
    }
    .preview {
      display: block;
      inline-size: 4.5rem;
      block-size: 4.5rem;
      object-fit: contain;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--muted);
      image-rendering: auto;
    }
    .job-previews:hover .preview {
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
  readonly message = input.required<ChatMessage>();
  /** Der Job zur Nachricht, sofern bekannt; sonst zeigt der Chip nur «Auftrag». */
  readonly job = input<Job | undefined>(undefined);
  /** Ist der Thread dieser Nachricht gerade im Seitenbereich offen? */
  readonly selected = input(false);
  /** Die Job-Karte zeigen; im Thread desselben Jobs führt sie nirgendwo hin und entfällt. */
  readonly showJobCard = input(true);
  /** Bilder aus dem Thread des Jobs als Vorschau an der Karte zeigen (im Hauptkanal; im Thread stehen sie schon). */
  readonly showPreviews = input(true);
  /** Thread-Wurzel öffnen (die auslösende Nachricht des Jobs). */
  readonly openThread = output<string>();

  private readonly store = inject(ChatStore);

  protected workspaceId(): string {
    return this.store.projectScope.workspaceId;
  }
  protected readonly maxPreviews = 4;

  /** Bilder aus dem Thread des Jobs, sofern es welche gibt; sonst `null`. */
  protected readonly previews = computed<readonly ChatAttachment[] | null>(() => {
    if (!this.showPreviews() || this.message().jobId === null) {
      return null;
    }
    const images = this.store.threadImages().get(this.threadRootId()) ?? [];
    return images.length === 0 ? null : images;
  });

  protected previewLabel(count: number): string {
    return count === 1 ? "1 Bild im Thread öffnen" : `${String(count)} Bilder im Thread öffnen`;
  }

  /** Angehängte Bilder, die noch in der Ablage liegen (als Vorschau). */
  protected readonly fileImages = computed(() => this.message().files.filter((file) => file.fileId !== null && isPreviewImage(file.mimeType)));
  /** Alle anderen angehängten Dateien (als Chip mit Download). */
  protected readonly fileDocs = computed(() => this.message().files.filter((file) => file.fileId === null || !isPreviewImage(file.mimeType)));
  protected readonly size = formatSize;
  protected readonly kind = fileKindLabel;

  /** Adresse einer angehängten Datei in der Ablage; `download` erzwingt das Herunterladen. */
  protected fileUrl(file: ChatFile, download: boolean): string {
    const { workspaceId, projectId } = this.store.projectScope;
    return `/api/workspaces/${workspaceId}/projects/${projectId}/files/${file.fileId ?? ""}/content${download ? "?download=1" : ""}`;
  }

  /** Adresse der Bildbytes (`GET …/attachments/:id`) im Projekt dieses Chats. */
  protected imageUrl(image: ChatAttachment): string {
    const { workspaceId, projectId } = this.store.projectScope;
    return `/api/workspaces/${workspaceId}/projects/${projectId}/attachments/${image.id}`;
  }

  /** Die Frage des Agents, sofern die Nachricht eine ist (FR-CHAT-05). */
  protected question(): ChatQuestion | null {
    return this.message().question;
  }

  /** Der Agent, der fragt: Handle des Jobs, sonst der Anzeigename der Nachricht. */
  protected askerHandle(): string {
    return this.job()?.agentHandle ?? this.message().authorName ?? "Agent";
  }

  /** Die Kopie einer Frage im Hauptchat: Sie führt über die Karte in den Thread und braucht keine Job-Karte. */
  protected readonly isQuestionMirror = computed(() => this.message().question?.mirror === true);

  /** «Job #12 öffnen» an der Kopie im Hauptchat; im Thread nichts. */
  protected questionJobLabel(question: ChatQuestion): string | null {
    if (!question.mirror) {
      return null;
    }
    const job = this.job();
    return job === undefined ? "Thread öffnen" : `Thread von #${String(job.number)} öffnen`;
  }

  /**
   * Thread, den die Karte öffnet: der Thread des Jobs, sobald der Job bekannt ist. Hinweise wie «Change Set ist bereit
   * zur Freigabe» stehen im Hauptkanal und tragen nur die Job-ID; ohne den Job würde die Karte sonst den leeren Thread
   * der Hinweisnachricht öffnen, ohne Change Set und Aktionen.
   */
  protected threadRootId(): string {
    return jobThreadRootId(this.message(), this.job());
  }

  private readonly clock = inject(Clock);

  /** System- und Statusnachrichten bleiben schlichter Text; Menschen und Agents schreiben Markdown. */
  protected readonly plainKind = computed(() => this.message().kind === "system" || this.message().kind === "job_status");

  /**
   * Ein Auftrag, den ein Agent (Koordinator oder \`request_job\`) an einen anderen vergeben hat: Die Nachricht enthält den
   * vollen Auftragstext. Im Chat steht dann nur die Kopfzeile («Plan-Schritt …») und die Job-Karte; der Auftrag selbst ist
   * aufklappbar und als Markdown dargestellt.
   */
  protected readonly assignment = computed(() => assignmentOf(this.message(), this.job()));
  protected readonly parts = computed(() => bodyParts(this.message().body));

  protected statusLabel(job: Job): string {
    return jobStatusDisplay(job).label;
  }

  protected variant(job: Job): PillVariant {
    return jobStatusDisplay(job).variant;
  }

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
   * Der Koordinator-Job, dessen Antwort unter dieser Nachricht direkt im Chat steht: Eine Frage an den Koordinator
   * bekommt keine Job-Karte, sondern seine Antwort als eigene Nachricht (Pläne zeigt die Plan-Karte daneben).
   */
  protected readonly answerJob = computed<Job | undefined>(() => {
    const job = this.job();
    if (job === undefined || !job.coordinator || !this.showJobCard() || job.threadRootMessageId !== this.message().id) {
      return undefined;
    }
    return job;
  });

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly reviewBusy = signal(false);
  protected readonly reviewError = signal<string | null>(null);

  /**
   * Freigabe über den Koordinator: Beurteilt dieser Koordinator-Lauf das Change Set eines Jobs, steht unter seiner Antwort
   * «Freigeben und mergen» für genau dieses Change Set, damit niemand das Job-Panel suchen muss.
   */
  protected readonly reviewed = computed<Job | undefined>(() => {
    const job = this.answerJob();
    const target = job?.reviewsJobId ?? null;
    return target === null ? undefined : this.store.jobById().get(target);
  });

  protected isActive(job: Job): boolean {
    return isActiveJobStatus(job.status);
  }

  /** Stand des beurteilten Change Sets, wenn es nicht (mehr) offen ist. */
  protected reviewedLabel(job: Job): string | undefined {
    switch (job.changeSetStatus) {
      case null:
      case "open":
        return undefined;
      case "approved":
        return "freigegeben";
      case "merging":
        return "wird gemergt";
      case "merged":
        return "gemergt";
      case "partially_merged":
        return "teilweise gemergt";
      case "conflict":
        return "Konflikt";
      case "failed":
        return "Merge fehlgeschlagen";
      case "closed":
        return "geschlossen";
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
          this.reviewError.set(apiErrorMessage(error, "Das Change Set konnte nicht freigegeben werden."));
        },
      });
  }

  /** Stand, solange der Koordinator noch arbeitet; danach nichts. */
  protected answerProgress(job: Job): string | undefined {
    if (!isActiveJobStatus(job.status)) {
      return undefined;
    }
    return this.progress(job) ?? "Denkt nach …";
  }

  /** Status-Pille nur, wenn der Lauf nicht erfolgreich war. */
  protected failedLabel(job: Job): string | undefined {
    return job.status === "failed" || job.status === "cancelled" ? jobStatusDisplay(job).label : undefined;
  }

  protected timeOf(iso: string): string {
    return new Date(iso).toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit" });
  }

  protected authorLabel(): string {
    const message = this.message();
    switch (message.kind) {
      case "human":
        return message.authorName ?? "Unbekannt";
      case "agent":
        return message.authorName ?? "Agent";
      case "job_status":
        return "Auftrag";
      case "system":
        return "System";
    }
  }

  protected time(): string {
    return new Date(this.message().createdAt).toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit" });
  }
}
