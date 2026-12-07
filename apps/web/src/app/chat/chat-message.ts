import { ChangeDetectionStrategy, Component, inject, input, output } from "@angular/core";
import type { ChatAttachment, ChatMessage, ChatQuestion, Job, QuestionStatus } from "@orca/protocol";
import { ChatStore } from "./chat-store";
import { PlanCard } from "./plan-card";
import { jobChipText } from "./job-labels";

/** Eine Nachricht im Chat. Die Darstellung richtet sich nach dem Typ (FR-CHAT-02): Agents sind klar erkennbar. */
@Component({
  selector: "orca-chat-message",
  imports: [PlanCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article
      class="message"
      [class]="'message message--' + message().kind"
      [class.message--question]="question() !== null"
      [attr.data-kind]="message().kind"
      data-testid="chat-message"
    >
      <header>
        <strong>{{ authorLabel() }}</strong>
        @if (message().kind === "agent") {
          <span class="badge">Agent</span>
        }
        <time [attr.datetime]="message().createdAt">{{ time() }}</time>
      </header>
      @if (question(); as question) {
        <p class="question-heading" data-testid="question-heading">Frage von &#64;{{ askerHandle() }}</p>
      }
      @if (message().body !== "") {
        <p class="body">{{ message().body }}</p>
      }
      @for (image of message().attachments; track image.id) {
        <a class="image-link" [href]="imageUrl(image)" target="_blank" rel="noopener" data-testid="chat-image-link">
          <img class="image" [src]="imageUrl(image)" [alt]="message().body || image.fileName" loading="lazy" data-testid="chat-image" />
        </a>
      }
      @if (message().planId; as planId) {
        <orca-plan-card [planId]="planId" />
      }
      @if (question(); as question) {
        <p class="question-status" [attr.data-status]="question.status" data-testid="question-status">
          {{ questionStatusLabel(question.status) }}
        </p>
      }
      @if (message().jobId !== null) {
        <button type="button" class="job-chip" (click)="openThread.emit(threadRootId())" data-testid="job-chip">
          {{ chipText() }}
        </button>
      }
    </article>
  `,
  styles: `
    .message {
      padding: 0.5rem 0.75rem;
      border-radius: 6px;
      background: #fff;
      border: 1px solid #d0d7de;
    }
    .message--agent {
      background: #eef6fb;
      border-left: 4px solid #0b3d5c;
    }
    .message--job_status {
      background: #f6f8fa;
      font-size: 0.875rem;
      color: #57606a;
    }
    .message--system {
      background: transparent;
      border-style: dashed;
      font-style: italic;
      color: #57606a;
    }
    .message--question {
      background: #fff8e1;
      border-left: 4px solid #9a6700;
    }
    .question-heading {
      margin: 0.25rem 0 0;
      font-weight: 600;
      color: #7d4e00;
    }
    .question-status {
      margin: 0.25rem 0 0;
      font-size: 0.8125rem;
      color: #57606a;
    }
    .question-status[data-status="pending"] {
      color: #7d4e00;
      font-weight: 600;
    }
    header {
      display: flex;
      gap: 0.5rem;
      align-items: baseline;
      flex-wrap: wrap;
    }
    time {
      margin-left: auto;
      color: #57606a;
      font-size: 0.8125rem;
    }
    .badge {
      font-size: 0.75rem;
      padding: 0 0.375rem;
      border-radius: 4px;
      background: #0b3d5c;
      color: #fff;
    }
    .body {
      margin: 0.25rem 0 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .image-link {
      display: block;
      margin-top: 0.375rem;
    }
    .image {
      display: block;
      max-width: 100%;
      max-height: 24rem;
      object-fit: contain;
      border-radius: 6px;
      border: 1px solid #d0d7de;
    }
    .job-chip {
      margin-top: 0.375rem;
      padding: 0.125rem 0.5rem;
      font-size: 0.8125rem;
    }
  `,
})
export class ChatMessageItem {
  readonly message = input.required<ChatMessage>();
  /** Der Job zur Nachricht, sofern bekannt; sonst zeigt der Chip nur «Auftrag». */
  readonly job = input<Job | undefined>(undefined);
  /** Thread-Wurzel öffnen (die auslösende Nachricht des Jobs). */
  readonly openThread = output<string>();

  private readonly store = inject(ChatStore);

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

  protected questionStatusLabel(status: QuestionStatus): string {
    switch (status) {
      case "pending":
        return "Wartet auf Antwort";
      case "answered":
        return "Beantwortet";
      case "closed":
        return "Ohne Antwort beendet";
    }
  }

  protected threadRootId(): string {
    return this.message().threadId ?? this.message().id;
  }

  protected chipText(): string {
    const job = this.job();
    return job === undefined ? "Auftrag" : jobChipText(job);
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
