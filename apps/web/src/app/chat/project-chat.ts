import { ChangeDetectionStrategy, Component, inject, input, OnInit, viewChild } from "@angular/core";
import type { Job } from "@orca/protocol";
import { ProjectStream } from "../realtime/project-stream";
import { ChatComposer } from "./chat-composer";
import { ChatStore } from "./chat-store";
import { ChatMessageItem } from "./chat-message";
import { ThreadPanel } from "./thread-panel";

/** Der Hauptkanal eines Projekts (FR-CHAT-01): Nachrichten live, Ältere laden, Composer und offener Job-Thread. */
@Component({
  selector: "orca-project-chat",
  imports: [ChatMessageItem, ChatComposer, ThreadPanel],
  providers: [ChatStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="chat" aria-labelledby="chat-heading">
      <header class="chat-header">
        <h2 id="chat-heading">Chat</h2>
        <span class="hint" role="status" data-testid="stream-status">{{ stream.connectionLabel() }}</span>
      </header>

      @if (store.loadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      @if (store.nextCursor() !== null) {
        <button type="button" (click)="store.loadOlder()" [disabled]="store.loadingOlder()" data-testid="load-older">Ältere laden</button>
      }
      @if (store.messages().length === 0 && store.loadError() === null) {
        <p class="hint" data-testid="chat-empty">Noch keine Nachrichten. Mit @ schlagen Sie Agents und Teams vor; ein Auftrag entsteht beim Senden.</p>
      }
      <ol class="messages" data-testid="chat-messages">
        @for (message of store.messages(); track message.id) {
          <li><orca-chat-message [message]="message" [job]="jobOf(message.jobId)" (openThread)="store.openThread($event)" /></li>
        }
      </ol>

      <orca-chat-composer
        inputId="chat-composer"
        [candidates]="store.candidates()"
        [disabled]="store.posting()"
        (focused)="store.refreshCandidates()"
        (submitted)="send($event)"
      />
      @if (store.postError(); as message) {
        <p class="field-error" role="alert" data-testid="post-error">{{ message }}</p>
      }

      @if (store.openThreadId() !== null) {
        <orca-thread-panel />
      }
    </section>
  `,
  styles: `
    .chat {
      display: grid;
      gap: 0.5rem;
    }
    .chat-header {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 0.5rem;
    }
    h2 {
      margin: 0;
    }
    .messages {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      gap: 0.5rem;
    }
  `,
})
export class ProjectChat implements OnInit {
  protected readonly store = inject(ChatStore);
  protected readonly stream = inject(ProjectStream);
  private readonly composer = viewChild.required(ChatComposer);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  ngOnInit(): void {
    this.store.start(this.workspaceId(), this.projectId());
  }

  protected jobOf(jobId: string | null): Job | undefined {
    return jobId === null ? undefined : this.store.jobById().get(jobId);
  }

  protected send(body: string): void {
    this.store.post(body, null, () => {
      this.composer().clear();
    });
  }
}
