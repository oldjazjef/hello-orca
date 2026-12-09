import { formatUsage } from "../harness/usage-format";
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, signal, viewChild } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideX } from "@ng-icons/lucide";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { type ChangeSet, type Job, type JobRepository, type JobUsage, RetargetJobRequest, isActiveJobStatus } from "@orca/protocol";
import { ChangeSetView } from "./change-set";
import { ChatComposer, type ChatUploader, type ComposerSubmission } from "./chat-composer";
import { ChatStore } from "./chat-store";
import { ChatMessageItem } from "./chat-message";
import { Clock } from "../ui/clock";
import { Pill, type PillVariant } from "../ui/pill";
import { canRetargetJob, canRetryJob, jobDuration, jobNumberLabel, jobProgressText, jobStatusDisplay, jobTitle, usageLimitText } from "./job-labels";
import { JobOutputView } from "./job-output-view";
import { LoginRequired } from "./login-required";

/**
 * Thread eines Jobs (FR-CHAT-04) als Seitenbereich: Status, Titel, Agent, Laufzeit und Repositories im Kopf, darunter
 * Warteschlangengrund, Branch, Host und Besitzer (FR-JOB-11), Abbrechen (FR-JOB-08), Change Set, Live-Ausgabe und die
 * Nachrichten des Threads. Der Bereich ist ein «complementary»-Landmark; der Fokus geht beim Öffnen hinein, Escape
 * schliesst und gibt den Fokus an die Karte zurück. Der Server prüft Berechtigungen; eine abgelehnte Aktion zeigt seine
 * Meldung.
 */
@Component({
  selector: "orca-thread-panel",
  imports: [ChatMessageItem, ChatComposer, ChangeSetView, JobOutputView, ReactiveFormsModule, Pill, NgIcon, LoginRequired],
  providers: [provideIcons({ lucideX })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(keydown)": "onKeydown($event)" },
  template: `
    <aside class="thread" role="complementary" aria-labelledby="thread-heading" tabindex="-1" #panel data-testid="thread-panel">
      <header class="thread-header">
        <div class="title-line">
          @if (job(); as job) {
            <orca-pill [variant]="variant(job)" data-testid="job-status">{{ statusLabel(job) }}</orca-pill>
          }
          <h3 id="thread-heading">{{ heading() }}</h3>
          <button type="button" class="icon-close" (click)="store.closeThread()" aria-label="Schliessen" data-testid="thread-close">
            <ng-icon name="lucideX" size="18" aria-hidden="true" />
          </button>
        </div>
        @if (job(); as job) {
          <p class="meta" data-testid="job-meta">
            &#64;{{ job.agentHandle }} · {{ job.agentName }} · Team {{ job.teamName }}@if (duration(job); as text) { · {{ text }}} · {{ repositoryAliases(job) }}
          </p>
        }
      </header>

      <div class="body">
        @if (job(); as job) {
          @if (job.waitingForLogin !== null) {
            <orca-login-required [job]="job" [workspaceId]="store.projectScope.workspaceId" />
          }
          <dl class="facts" data-testid="job-facts">
            @if (job.status === "queued" && job.queueReason !== null && job.usageLimitUntil === null) {
              <dt>Warteschlange</dt>
              <dd data-testid="queue-reason">{{ job.queueReason }}</dd>
            }
            @if (job.status === "queued" && usageLimit(job); as text) {
              <dt>Nutzungsvolumen</dt>
              <dd data-testid="usage-limit">{{ text }}</dd>
            }
            @if (job.status !== "queued" && progress(job); as text) {
              <dt>Gerade</dt>
              <dd data-testid="job-activity">{{ text }}</dd>
            }
            <dt>Branch</dt>
            <dd><code>{{ job.branch }}</code></dd>
            <dt>Modell</dt>
            <dd data-testid="job-model">{{ job.model ?? "Standard der CLI" }}</dd>
            <dt>Host</dt>
            <dd data-testid="job-host">{{ job.hostName ?? "Noch kein Host zugewiesen" }}</dd>
            @if (job.usage !== null) {
              <dt>Verbrauch</dt>
              <dd data-testid="job-usage">{{ usageText(job.usage) }}</dd>
            }
            <dt>Runner-Besitzer</dt>
            <dd data-testid="job-owner">{{ job.runnerOwnerName ?? "–" }}</dd>
            @if (job.error !== null) {
              <dt>Fehler</dt>
              <dd class="field-error" data-testid="job-error">{{ job.error }}</dd>
            }
          </dl>
          @if (active(job) || retryable(job)) {
            <div class="inline-actions">
              @if (active(job)) {
                <button type="button" (click)="store.cancelJob(job)" data-testid="cancel-job">Abbrechen</button>
              }
              @if (retryable(job)) {
                <button type="button" (click)="store.retryJob(job)" data-testid="retry-job">Erneut versuchen</button>
              }
            </div>
          }
          @if (retargetable(job)) {
            <form class="retarget form" [formGroup]="retargetForm" (ngSubmit)="retarget(job)" data-testid="retarget-form">
              <label for="retarget-target">Einem anderen Team oder Agent zuweisen (Handle, ohne &#64;)</label>
              <div class="inline-actions">
                <input id="retarget-target" formControlName="target" autocomplete="off" data-testid="retarget-target" />
                <button type="submit" data-testid="retarget-job">Zuweisen</button>
              </div>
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
            <li><orca-chat-message [message]="message" [job]="jobOf(message.jobId)" [showPreviews]="false" [showJobCard]="message.jobId !== job()?.id" (openThread)="store.openThread($event)" /></li>
          }
        </ol>
      </div>

      <footer class="thread-foot">
        <orca-chat-composer
          inputId="thread-composer"
          [placeholder]="composerPlaceholder()"
          [startsJobs]="false"
          [compact]="true"
          [disabled]="store.posting()"
          [uploader]="upload"
          (submitted)="send($event)"
        />
        @if (store.postError(); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
      </footer>
    </aside>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      block-size: 100%;
    }
    .thread {
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      flex: 1;
      background: var(--card);
    }
    .thread:focus {
      outline: none;
    }
    .thread-header {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 5);
      border-block-end: var(--border-width) solid var(--border);
    }
    .title-line {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2.5);
    }
    h3 {
      flex: 1;
      min-inline-size: 0;
      font-size: var(--text-lg);
      overflow-wrap: anywhere;
    }
    .icon-close {
      display: inline-grid;
      place-items: center;
      flex: none;
      inline-size: 2rem;
      block-size: 2rem;
      border: 0;
      border-radius: var(--control-radius);
      background: transparent;
      color: var(--muted-foreground);
      cursor: pointer;
    }
    .icon-close:hover {
      background: var(--muted);
      color: var(--foreground);
    }
    .meta {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .body {
      flex: 1;
      min-block-size: 0;
      overflow-y: auto;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      align-content: start;
      gap: calc(var(--spacing) * 4);
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 5);
    }
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: calc(var(--spacing) * 1) calc(var(--spacing) * 3);
      margin: 0;
      font-size: var(--text-sm);
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .retarget .inline-actions input {
      flex: 1;
      inline-size: auto;
      min-inline-size: 0;
    }
    .thread-messages {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
    }
    .thread-messages:empty {
      display: none;
    }
    .thread-foot {
      display: grid;
      gap: calc(var(--spacing) * 1);
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border-block-start: var(--border-width) solid var(--border);
    }
  `,
})
export class ThreadPanel {
  protected readonly store = inject(ChatStore);
  private readonly composer = viewChild.required(ChatComposer);
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>("panel");
  private readonly clock = inject(Clock);
  /** Das Element, das vor dem Öffnen den Fokus hatte (die Auftragskarte); es bekommt ihn beim Schliessen zurück. */
  private readonly returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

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
    return job === undefined ? "Thread" : `${jobNumberLabel(job)} ${jobTitle(job)}`;
  });

  constructor() {
    afterNextRender(() => {
      this.panel().nativeElement.focus();
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.returnFocus?.isConnected === true) {
        this.returnFocus.focus();
      }
    });
  }

  /** Escape schliesst den Bereich, sofern nicht gerade ein Vorschlagsmenü im Composer es abgefangen hat. */
  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.stopPropagation();
      this.store.closeThread();
    }
  }

  protected variant(job: Job): PillVariant {
    return jobStatusDisplay(job).variant;
  }

  protected progress(job: Job): string | undefined {
    return jobProgressText(job, this.clock.now());
  }

  protected usageText(usage: JobUsage): string {
    return formatUsage(usage);
  }

  protected usageLimit(job: Job): string | undefined {
    return usageLimitText(job, this.clock.now());
  }

  protected duration(job: Job): string | undefined {
    return jobDuration(job, this.clock.now());
  }

  protected statusLabel(job: Job): string {
    return jobStatusDisplay(job).label;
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

  protected readonly upload: ChatUploader = (name, content) => this.store.uploadChatFile(name, content);

  protected send(submission: ComposerSubmission): void {
    const rootId = this.store.openThreadId();
    if (rootId !== null) {
      this.store.post(
        submission.body,
        rootId,
        () => {
          this.composer().clear();
        },
        submission.fileIds,
      );
    }
  }
}
