import { formatUsage } from "../harness/usage-format";
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, signal, viewChild } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideX } from "@ng-icons/lucide";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { type ChangeSet, HANDLE_PATTERN, type Job, type JobRepository, type JobUsage, RetargetJobRequest, isActiveJobStatus } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { ChangeSetView } from "./change-set";
import { ChatComposer, type ChatUploader, type ComposerSubmission } from "./chat-composer";
import { ChatStore } from "./chat-store";
import { ChatMessageItem } from "./chat-message";
import { Clock } from "../ui/clock";
import { ImageGallery } from "../ui/image-viewer";
import { Pill, type PillVariant } from "../ui/pill";
import { verifyText } from "./verify-text";
import { canRetargetJob, canRetryJob, continuesOnReply, jobDuration, latestThreadJob, jobNumberLabel, jobProgressText, jobStatusDisplay, jobTitle, usageLimitText } from "./job-labels";
import { JobOutputView } from "./job-output-view";
import { LoginRequired } from "./login-required";
import { ChainLimit } from "./chain-limit";

/**
 * Thread of a job (FR-CHAT-04) as a side panel: status, title, agent, duration and repositories in the header, below
 * that the queue reason, branch, host and owner (FR-JOB-11), cancel (FR-JOB-08), change set, live output and the
 * thread's messages. The panel is a "complementary" landmark; focus moves into it when it opens, Escape closes it and
 * returns focus to the card. The server checks permissions; a rejected action shows its message.
 */
@Component({
  selector: "orca-thread-panel",
  imports: [ImageGallery, ChatMessageItem, ChatComposer, ChangeSetView, JobOutputView, ReactiveFormsModule, Pill, NgIcon, LoginRequired, ChainLimit],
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
          <button type="button" class="icon-close" (click)="store.closeThread()" [attr.aria-label]="t('chat.thread.close')" data-testid="thread-close">
            <ng-icon name="lucideX" size="18" aria-hidden="true" />
          </button>
        </div>
        @if (job(); as job) {
          <p class="meta" data-testid="job-meta">
            &#64;{{ job.agentHandle }} · {{ job.agentName }} · {{ t("chat.thread.team", { name: job.teamName }) }}@if (duration(job); as text) { · {{ text }}} · {{ repositoryAliases(job) }}
          </p>
        }
      </header>

      <div class="body">
        @if (job(); as job) {
          @if (job.waitingForLogin !== null) {
            <orca-login-required [job]="job" [workspaceId]="store.projectScope.workspaceId" />
          }
          <orca-chain-limit [job]="job" />
          <dl class="facts" data-testid="job-facts">
            @if (job.status === "queued" && job.queueReason !== null && job.usageLimitUntil === null && !job.chainHeld) {
              <dt>{{ t("chat.thread.queue") }}</dt>
              <dd data-testid="queue-reason">{{ job.queueReason }}</dd>
            }
            @if (job.status === "queued" && usageLimit(job); as text) {
              <dt>{{ t("chat.thread.usage") }}</dt>
              <dd data-testid="usage-limit">{{ text }}</dd>
            }
            @if (job.status !== "queued" && progress(job); as text) {
              <dt>{{ t("chat.thread.now") }}</dt>
              <dd data-testid="job-activity">{{ text }}</dd>
            }
            <dt>{{ t("chat.thread.branch") }}</dt>
            <dd><code>{{ job.branch }}</code></dd>
            <dt>{{ t("chat.thread.model") }}</dt>
            <dd data-testid="job-model">{{ job.model ?? t("chat.thread.defaultModel") }}</dd>
            <dt>Host</dt>
            <dd data-testid="job-host">{{ job.hostName ?? t("chat.thread.noHost") }}</dd>
            @if (checksText(job); as text) {
              <dt>{{ t("chat.thread.checks") }}</dt>
              <dd [class.field-error]="job.verify?.ok === false" data-testid="job-checks">{{ text }}</dd>
            }
            @if (job.usage !== null) {
              <dt>{{ t("chat.thread.consumption") }}</dt>
              <dd data-testid="job-usage">{{ usageText(job.usage) }}</dd>
            }
            <dt>{{ t("chat.thread.runnerOwner") }}</dt>
            <dd data-testid="job-owner">{{ job.runnerOwnerName ?? "–" }}</dd>
            @if (job.error !== null) {
              <dt>{{ t("chat.thread.error") }}</dt>
              <dd class="field-error" data-testid="job-error">{{ job.error }}</dd>
            }
          </dl>
          @if (active(job) || retryable(job)) {
            <div class="inline-actions">
              @if (active(job)) {
                <button type="button" (click)="store.cancelJob(job)" data-testid="cancel-job">{{ t("chat.thread.cancel") }}</button>
              }
              @if (retryable(job)) {
                <button type="button" (click)="store.retryJob(job)" data-testid="retry-job">{{ t("chat.thread.retry") }}</button>
              }
            </div>
          }
          @if (retargetable(job)) {
            <form class="retarget form" [formGroup]="retargetForm" (ngSubmit)="retarget(job)" data-testid="retarget-form">
              <label for="retarget-target">{{ t("chat.thread.retargetLabel") }}</label>
              <div class="inline-actions">
                <input id="retarget-target" formControlName="target" autocomplete="off" data-testid="retarget-target" />
                <button type="submit" data-testid="retarget-job">{{ t("chat.thread.retarget") }}</button>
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
        <ol class="thread-messages" orcaImageGallery data-testid="thread-messages">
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
  protected readonly t = t;
  protected readonly store = inject(ChatStore);
  private readonly composer = viewChild.required(ChatComposer);
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>("panel");
  private readonly clock = inject(Clock);
  /** The element that had focus before opening (the task card); it gets focus back on closing. */
  private readonly returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  protected readonly job = computed<Job | undefined>(() => this.store.openJob());
  private readonly fb = inject(NonNullableFormBuilder);
  protected readonly retargetForm = this.fb.group({ target: "" });
  protected readonly retargetError = signal<string | null>(null);
  /** The change set only belongs to the open job if the loaded detail matches it. */
  protected readonly changeSet = computed<readonly JobRepository[]>(() => {
    const detail = this.store.openJobDetail();
    const job = this.job();
    if (job === undefined || detail?.id !== job.id) {
      return [];
    }
    return detail.repositories;
  });
  /** The open job's change set once its detail is loaded. */
  protected readonly changeSetOf = computed<ChangeSet | null>(() => {
    const detail = this.store.openJobDetail();
    const job = this.job();
    if (job === undefined || detail?.id !== job.id) {
      return null;
    }
    return detail.changeSet;
  });
  /** If the job is waiting for a reply, the thread composer answers the question (FR-MCP-03). */
  protected readonly composerPlaceholder = computed(() => {
    const root = this.job();
    if (root === undefined) {
      return t("chat.thread.placeholderReply");
    }
    const threadJobs = this.store
      .threadMessages()
      .map((message) => this.jobOf(message.jobId))
      .filter((job): job is Job => job !== undefined);
    const latest = latestThreadJob(root, threadJobs);
    if (latest.status === "waiting_for_input") {
      return t("chat.thread.placeholderAnswer");
    }
    // A reply to a finished job continues the work (same agent, same thread).
    return continuesOnReply(latest) ? t("chat.thread.placeholderContinue") : t("chat.thread.placeholderReply");
  });
  protected readonly heading = computed(() => {
    const job = this.job();
    return job === undefined ? t("chat.thread.heading") : `${jobNumberLabel(job)} ${jobTitle(job)}`;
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

  /** Escape closes the panel unless a suggestion menu in the composer has just handled it. */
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

  /** Result of the verify loop ("green after 1 repair round: pnpm run test"); `undefined` if nothing was checked. */
  protected checksText(job: Job): string | undefined {
    return verifyText(job.verify);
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

  /** Retry only for failed and cancelled jobs (FR-JOB-10). */
  protected retryable(job: Job): boolean {
    return canRetryJob(job);
  }

  /** Reassigning (FR-KOOR-04) for waiting jobs; the server decides whether the user may. */
  protected retargetable(job: Job): boolean {
    return canRetargetJob(job);
  }

  protected retarget(job: Job): void {
    const raw = this.retargetForm.getRawValue().target;
    const parsed = RetargetJobRequest.safeParse({ target: raw });
    if (!parsed.success || !HANDLE_PATTERN.test(parsed.data.target)) {
      this.retargetError.set(t("chat.thread.invalidHandle"));
      return;
    }
    this.retargetError.set(null);
    this.store.retargetJob(job, parsed.data.target);
    this.retargetForm.reset({ target: "" });
  }

  /** Cancelling only makes sense for running jobs; the server decides whether the user may. */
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
