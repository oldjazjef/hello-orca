import { ChangeDetectionStrategy, Component, computed, inject, signal, viewChild } from "@angular/core";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { type ChangeSet, type Job, type JobRepository, RetargetJobRequest, isActiveJobStatus } from "@orca/protocol";
import { ChangeSetView } from "./change-set";
import { ChatComposer } from "./chat-composer";
import { ChatStore } from "./chat-store";
import { ChatMessageItem } from "./chat-message";
import { canRetargetJob, canRetryJob, JOB_STATUS_LABELS } from "./job-labels";
import { JobOutputView } from "./job-output-view";

/**
 * Thread eines Jobs (FR-CHAT-04): Auftrag mit Status, Warteschlangengrund, Branch, Agent, Host und Besitzer
 * (FR-JOB-11), Abbrechen (FR-JOB-08) und die Nachrichten des Threads. Der Server prüft Berechtigungen; eine
 * abgelehnte Aktion zeigt seine Meldung.
 */
@Component({
  selector: "orca-thread-panel",
  imports: [ChatMessageItem, ChatComposer, ChangeSetView, JobOutputView, ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="thread" aria-labelledby="thread-heading" data-testid="thread-panel">
      <header class="thread-header">
        <h3 id="thread-heading">{{ heading() }}</h3>
        <button type="button" (click)="store.closeThread()" data-testid="thread-close">Schliessen</button>
      </header>

      @if (job(); as job) {
        <dl class="facts" data-testid="job-facts">
          <dt>Status</dt>
          <dd data-testid="job-status">{{ statusLabel(job) }}</dd>
          @if (job.status === "queued" && job.queueReason !== null) {
            <dt>Warteschlange</dt>
            <dd data-testid="queue-reason">{{ job.queueReason }}</dd>
          }
          <dt>Agent</dt>
          <dd>{{ job.agentName }} (&#64;{{ job.agentHandle }}) · Team {{ job.teamName }}</dd>
          <dt>Branch</dt>
          <dd><code>{{ job.branch }}</code></dd>
          <dt>Repositories</dt>
          <dd>{{ repositoryAliases(job) }}</dd>
          <dt>Host</dt>
          <dd data-testid="job-host">{{ job.hostName ?? "Noch kein Host zugewiesen" }}</dd>
          <dt>Runner-Besitzer</dt>
          <dd data-testid="job-owner">{{ job.runnerOwnerName ?? "–" }}</dd>
          @if (job.error !== null) {
            <dt>Fehler</dt>
            <dd class="field-error" data-testid="job-error">{{ job.error }}</dd>
          }
        </dl>
        @if (active(job)) {
          <button type="button" (click)="store.cancelJob(job)" data-testid="cancel-job">Abbrechen</button>
        }
        @if (retryable(job)) {
          <button type="button" (click)="store.retryJob(job)" data-testid="retry-job">Erneut versuchen</button>
        }
        @if (retargetable(job)) {
          <form class="retarget" [formGroup]="retargetForm" (ngSubmit)="retarget(job)" data-testid="retarget-form">
            <label for="retarget-target">Einem anderen Team oder Agent zuweisen (Handle, ohne @)</label>
            <input id="retarget-target" formControlName="target" autocomplete="off" data-testid="retarget-target" />
            <button type="submit" data-testid="retarget-job">Zuweisen</button>
            @if (retargetError(); as message) {
              <p class="field-error" role="alert" data-testid="retarget-error">{{ message }}</p>
            }
          </form>
        }
        <orca-change-set
          [repositories]="changeSet()"
          [changeSet]="changeSetOf()"
          [busy]="store.changeSetBusy()"
          (approve)="store.approveChangeSet(job)"
          (refresh)="store.refreshChangeSet(job)"
          (resolveConflicts)="store.resolveConflicts(job)"
        />
        <orca-job-output
          [workspaceId]="store.projectScope.workspaceId"
          [projectId]="store.projectScope.projectId"
          [jobId]="job.id"
        />
        @if (store.jobActionError(); as message) {
          <p class="field-error" role="alert" data-testid="cancel-error">{{ message }}</p>
        }
      }

      @if (store.threadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      <ol class="thread-messages" data-testid="thread-messages">
        @for (message of store.threadMessages(); track message.id) {
          <li><orca-chat-message [message]="message" [job]="jobOf(message.jobId)" (openThread)="store.openThread($event)" /></li>
        }
      </ol>
      <orca-chat-composer
        inputId="thread-composer"
        [placeholder]="composerPlaceholder()"
        [startsJobs]="false"
        [disabled]="store.posting()"
        (submitted)="send($event)"
      />
      @if (store.postError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
    </section>
  `,
  styles: `
    .thread {
      margin-top: 1rem;
      padding: 0.75rem 1rem;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--card);
      display: grid;
      gap: 0.5rem;
    }
    .thread-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
    }
    h3 {
      margin: 0;
    }
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 0.25rem 0.75rem;
      margin: 0;
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .thread-messages {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      gap: 0.5rem;
    }
  `,
})
export class ThreadPanel {
  protected readonly store = inject(ChatStore);
  private readonly composer = viewChild.required(ChatComposer);

  protected readonly job = computed<Job | undefined>(() => this.store.openJob());
  private readonly fb = inject(NonNullableFormBuilder);
  protected readonly retargetForm = this.fb.group({ target: "" });
  protected readonly retargetError = signal<string | null>(null);
  /** Der Change Set gehört nur dann zum offenen Job, wenn das geladene Detail zu ihm passt. */
  protected readonly changeSet = computed<readonly JobRepository[]>(() => {
    const detail = this.store.openJobDetail();
    const job = this.job();
    if (job === undefined || detail?.id !== job.id) {
      return [];
    }
    return detail.repositories;
  });
  /** Das Change Set des offenen Jobs, sobald sein Detail geladen ist. */
  protected readonly changeSetOf = computed<ChangeSet | null>(() => {
    const detail = this.store.openJobDetail();
    const job = this.job();
    if (job === undefined || detail?.id !== job.id) {
      return null;
    }
    return detail.changeSet;
  });
  /** Wartet der Job auf eine Antwort, beantwortet der Thread-Composer die Frage (FR-MCP-03). */
  protected readonly composerPlaceholder = computed(() =>
    this.job()?.status === "waiting_for_input" ? "Antwort auf die Frage …" : "Im Thread antworten …",
  );
  protected readonly heading = computed(() => {
    const job = this.job();
    return job === undefined ? "Thread" : `Auftrag #${String(job.number)}`;
  });

  protected statusLabel(job: Job): string {
    return JOB_STATUS_LABELS[job.status];
  }

  protected repositoryAliases(job: Job): string {
    return job.repositoryAliases.length === 0 ? "–" : job.repositoryAliases.join(", ");
  }

  /** Erneut versuchen nur für fehlgeschlagene und abgebrochene Jobs (FR-JOB-10). */
  protected retryable(job: Job): boolean {
    return canRetryJob(job);
  }

  /** Umverteilen (FR-KOOR-04) für wartende Jobs; ob der Benutzer es darf, entscheidet der Server. */
  protected retargetable(job: Job): boolean {
    return canRetargetJob(job);
  }

  protected retarget(job: Job): void {
    const parsed = RetargetJobRequest.safeParse({ target: this.retargetForm.getRawValue().target });
    if (!parsed.success) {
      this.retargetError.set(parsed.error.issues[0]?.message ?? "Ungültiges Handle.");
      return;
    }
    this.retargetError.set(null);
    this.store.retargetJob(job, parsed.data.target);
    this.retargetForm.reset({ target: "" });
  }

  /** Abbrechen ist nur für laufende Jobs sinnvoll; ob der Benutzer es darf, entscheidet der Server. */
  protected active(job: Job): boolean {
    return isActiveJobStatus(job.status);
  }

  protected jobOf(jobId: string | null): Job | undefined {
    return jobId === null ? undefined : this.store.jobById().get(jobId);
  }

  protected send(body: string): void {
    const rootId = this.store.openThreadId();
    if (rootId !== null) {
      this.store.post(body, rootId, () => {
        this.composer().clear();
      });
    }
  }
}
