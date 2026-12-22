import { DestroyRef, computed, inject, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { ChangeSet, ChatAttachment, ChatMessage, ContextMentionCandidate, Job, JobDetail, MentionCandidate, ProjectFile, ThreadImage } from "@orca/protocol";
import { filter, type Observable } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { withLatestReply } from "./job-labels";

/**
 * State of the project chat: main channel, open job thread, jobs and @mention suggestions. Provided per chat view
 * (not global). Live updates arrive via the `ProjectStream` (`messageCreated`, `jobUpdated`).
 */
@Injectable()
export class ChatStore {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);
  private workspaceId = "";
  private projectId = "";
  private started = false;

  /** The chat whose main channel is shown: `null` = main chat, otherwise an own chat (for a fork with the inherited history). */
  readonly chatId = signal<string | null>(null);

  readonly messages = signal<readonly ChatMessage[]>([]);
  readonly nextCursor = signal<string | null>(null);
  readonly loadingOlder = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly posting = signal(false);
  readonly postError = signal<string | null>(null);
  readonly candidates = signal<readonly MentionCandidate[]>([]);
  /** References, boards, files and jobs for `@ref:`, `@board:`, `@file:`, `@job:`. */
  readonly contextCandidates = signal<readonly ContextMentionCandidate[]>([]);
  readonly jobs = signal<readonly Job[]>([]);
  readonly jobActionError = signal<string | null>(null);
  /** Error when archiving or restoring a flow ("Jobs" tab). */
  readonly flowArchiveError = signal<string | null>(null);
  /** Is an action on the change set running (approval, query, conflict job)? */
  readonly changeSetBusy = signal(false);
  /** Counts every change to messages or jobs; plans in the chat then reload their state (FR-KOOR-05). */
  readonly planRefresh = signal(0);

  /** Thread root (the triggering message of a job) whose thread is currently open: always the thread of a work. */
  readonly openThreadId = signal<string | null>(null);
  /**
   * Sub-task of the open work that the panel shows (status, change set, output; replies address it): a job whose root
   * message is in the thread. `null` = the work itself.
   */
  readonly focusJobId = signal<string | null>(null);
  readonly threadMessages = signal<readonly ChatMessage[]>([]);
  readonly threadError = signal<string | null>(null);
  /** Detail (change set, summary) of the job in the open thread; reloaded on every change to the job. */
  readonly openJobDetail = signal<JobDetail | undefined>(undefined);

  /** Jobs by ID; for chips in the chat. */
  /** Images from job threads, for the preview on the job card in the main channel; supplemented live via `messageCreated`. */
  private readonly threadImageList = signal<readonly ThreadImage[]>([]);
  /** Images per thread root, oldest first. */
  readonly threadImages = computed(() => {
    const byThread = new Map<string, ChatAttachment[]>();
    for (const image of this.threadImageList()) {
      byThread.set(image.threadId, [...(byThread.get(image.threadId) ?? []), image.attachment]);
    }
    return byThread;
  });
  readonly jobById = computed(() => new Map(this.jobs().map((job): [string, Job] => [job.id, job])));

  /** The job that owns the open thread: the work (`undefined` if the thread belongs to no job). */
  readonly workJob = computed(() => {
    const threadId = this.openThreadId();
    return threadId === null ? undefined : this.jobs().find((job) => job.threadRootMessageId === threadId);
  });

  /** The job the panel shows: the focused sub-task, otherwise the work. */
  readonly openJob = computed(() => {
    const focus = this.focusJobId();
    return (focus === null ? undefined : this.jobById().get(focus)) ?? this.workJob();
  });

  /** Sub-tasks per work (job ID → its sub-tasks by number): jobs started from it that run in its thread. */
  readonly subTasks = computed(() => {
    const byWork = new Map<string, Job[]>();
    for (const job of this.jobs()) {
      if (job.workJobId !== null) {
        byWork.set(job.workJobId, [...(byWork.get(job.workJobId) ?? []), job]);
      }
    }
    return byWork;
  });

  /** Workspace and project of this view, e.g. for a job's output. */
  get projectScope(): { readonly workspaceId: string; readonly projectId: string } {
    return { workspaceId: this.workspaceId, projectId: this.projectId };
  }

  /** Loads messages, jobs and suggestions and watches the project. Call once per view. */
  start(workspaceId: string, projectId: string): void {
    this.workspaceId = workspaceId;
    this.projectId = projectId;
    const release = this.stream.follow(projectId);
    this.destroyRef.onDestroy(release);
    this.stream.events
      .pipe(
        filter((event) => event.projectId === projectId),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        switch (event.type) {
          case "messageCreated":
            this.onMessageCreated(event.message);
            this.planRefresh.update((value) => value + 1);
            break;
          case "messageUpdated":
            // A question was answered or closed: the new version replaces the old one (FR-MCP-03).
            this.onMessageCreated(event.message);
            this.planRefresh.update((value) => value + 1);
            break;
          case "jobUpdated":
            this.upsertJob(event.job);
            this.planRefresh.update((value) => value + 1);
            break;
          case "runnerUpdated":
            // Runner events belong to the runner section on the project page.
            break;
          case "jobOutput":
            // The view loads the output itself (`JobOutputStore`).
            break;
          case "chatsChanged":
            // The list of chats is kept by `ProjectChats`.
            break;
          case "schedulesChanged":
            // Schedules are kept by `ProjectSchedules`.
            break;
        }
      });
    this.started = true;
    this.loadMain();
    this.loadJobs();
    this.loadThreadImages();
    this.refreshCandidates();
  }

  /** Switches the displayed chat (`null` = main chat); reloads its history. Jobs and threads stay project-wide. */
  selectChat(chatId: string | null): void {
    if (this.chatId() === chatId) {
      return;
    }
    this.chatId.set(chatId);
    this.messages.set([]);
    this.nextCursor.set(null);
    this.loadError.set(null);
    this.postError.set(null);
    if (this.started) {
      this.loadMain();
    }
  }

  /** Reload suggestions, e.g. when the composer gets focus (teams and agents may have changed). */
  refreshCandidates(): void {
    this.api
      .listMentionCandidates(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.candidates.set(response.candidates);
        },
        error: () => {
          // Without suggestions writing still works; the @mention is then typed by hand.
        },
      });
    this.api
      .listContextMentionCandidates(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.contextCandidates.set(response.candidates);
        },
        error: () => {
          // As above: @ref:, @board:, @file:, @job: can still be typed by hand.
        },
      });
  }

  loadOlder(): void {
    const cursor = this.nextCursor();
    if (cursor === null || this.loadingOlder()) {
      return;
    }
    this.loadingOlder.set(true);
    const chatId = this.chatId();
    this.api
      .listMessages(this.workspaceId, this.projectId, { before: cursor, ...(chatId === null ? {} : { chatId }) })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.loadingOlder.set(false);
          if (this.chatId() !== chatId) {
            return;
          }
          this.nextCursor.set(response.nextCursor);
          this.messages.update((current) => mergeMessages(response.messages, current));
        },
        error: (error: unknown) => {
          this.loadingOlder.set(false);
          this.loadError.set(apiErrorMessage(error, t("chat.store.loadOlderFailed")));
        },
      });
  }

  /** Uploads a file for a message (into the project files under `chat/…`); the ID then goes along with `post`. */
  uploadChatFile(name: string, content: Blob): Observable<ProjectFile> {
    return this.api.uploadChatFile(this.workspaceId, this.projectId, name, content);
  }

  /**
   * Writes to the main channel (`threadId` `null`) or to a job's thread, optionally with attached files from the
   * project files. `onSent` runs on success.
   */
  post(body: string, threadId: string | null, onSent: () => void, fileIds: readonly string[] = []): void {
    if (this.posting()) {
      return;
    }
    this.posting.set(true);
    this.postError.set(null);
    this.api
      .postMessage(this.workspaceId, this.projectId, { body, threadId, chatId: threadId === null ? this.chatId() : null, fileIds: [...fileIds] })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (message) => {
          this.posting.set(false);
          this.onMessageCreated(message);
          onSent();
        },
        error: (error: unknown) => {
          this.posting.set(false);
          this.postError.set(apiErrorMessage(error, t("chat.store.sendFailed")));
        },
      });
  }

  /**
   * Opens a thread by the root of a job: a work opens its own thread; a sub-task opens the thread of its work with the
   * sub-task in focus.
   */
  /** The newest attempt of the job with this number, if it is loaded. */
  jobByNumber(jobNumber: number): Job | undefined {
    return this.jobs()
      .filter((job) => job.number === jobNumber)
      .reduce<Job | undefined>((best, job) => (best === undefined || job.attempt > best.attempt ? job : best), undefined);
  }

  /** Opens the thread of the job with this number (`#12` in a text); unknown numbers do nothing. */
  openJobNumber(jobNumber: number): void {
    const job = this.jobByNumber(jobNumber);
    if (job !== undefined) {
      this.openThread(job.threadRootMessageId);
    }
  }

  openThread(rootId: string): void {
    const job = this.jobs().find((candidate) => candidate.threadRootMessageId === rootId);
    const threadId = job?.workThreadId ?? rootId;
    const focus = job !== undefined && job.workThreadId !== job.threadRootMessageId ? job.id : null;
    if (this.openThreadId() === threadId) {
      this.focusJob(focus);
      return;
    }
    this.focusJobId.set(focus);
    this.openThreadId.set(threadId);
    this.threadMessages.set([]);
    this.threadError.set(null);
    this.jobActionError.set(null);
    this.openJobDetail.set(undefined);
    this.loadOpenJobDetail();
    this.api
      .listMessages(this.workspaceId, this.projectId, { threadId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          if (this.openThreadId() === threadId) {
            this.threadMessages.set(mergeMessages(response.messages, this.threadMessages()));
          }
        },
        error: (error: unknown) => {
          if (this.openThreadId() === threadId) {
            this.threadError.set(apiErrorMessage(error, t("chat.store.threadLoadFailed")));
          }
        },
      });
  }

  /** Shows a sub-task of the open work in the panel, or the work itself (`null`). */
  focusJob(jobId: string | null): void {
    if (this.focusJobId() === jobId) {
      return;
    }
    this.focusJobId.set(jobId);
    this.jobActionError.set(null);
    this.openJobDetail.set(undefined);
    this.loadOpenJobDetail();
  }

  closeThread(): void {
    this.openThreadId.set(null);
    this.focusJobId.set(null);
    this.threadMessages.set([]);
    this.openJobDetail.set(undefined);
  }

  /** Retry (FR-JOB-10) for failed or cancelled jobs; the new job opens in the thread. */
  retryJob(job: Job): void {
    this.jobActionError.set(null);
    this.api
      .retryJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          this.upsertJob(created);
          this.openThread(created.threadRootMessageId);
        },
        error: (error: unknown) => {
          this.jobActionError.set(apiErrorMessage(error, t("chat.store.retryFailed")));
        },
      });
  }

  /** Reassigning a waiting job (FR-KOOR-04); the job stays in the queue and gets the new agent. */
  retargetJob(job: Job, target: string): void {
    this.jobActionError.set(null);
    this.api
      .retargetJob(this.workspaceId, this.projectId, job.id, { target })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.upsertJob(updated);
        },
        error: (error: unknown) => {
          this.jobActionError.set(apiErrorMessage(error, t("chat.store.retargetFailed")));
        },
      });
  }

  /**
   * Archive or restore a flow (display only). The jobs are switched locally at once and reconciled with the
   * server's answer; if the call fails, the old state applies again.
   */
  archiveFlow(jobs: readonly Job[], archived: boolean): void {
    this.flowArchiveError.set(null);
    const before = new Map(jobs.map((job): [string, Job] => [job.id, job]));
    const archivedAt = archived ? new Date().toISOString() : null;
    this.jobs.update((current) => current.map((job) => (before.has(job.id) ? { ...job, flowArchivedAt: archivedAt } : job)));
    this.api
      .archiveJobFlow(this.workspaceId, this.projectId, { jobIds: [...before.keys()], archived })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const updated = new Map(response.jobs.map((job): [string, Job] => [job.id, job]));
          this.jobs.update((current) => current.map((job) => updated.get(job.id) ?? job));
        },
        error: (error: unknown) => {
          this.jobs.update((current) => current.map((job) => (before.has(job.id) ? { ...job, flowArchivedAt: before.get(job.id)?.flowArchivedAt ?? null } : job)));
          this.flowArchiveError.set(apiErrorMessage(error, archived ? t("chat.store.archiveFlowFailed") : t("chat.store.restoreFlowFailed")));
        },
      });
  }

  /** Cancel (FR-JOB-08). The server checks the permission; a 403 message is shown. */
  cancelJob(job: Job): void {
    this.jobActionError.set(null);
    this.api
      .cancelJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.upsertJob(updated);
        },
        error: (error: unknown) => {
          this.jobActionError.set(apiErrorMessage(error, t("chat.store.cancelFailed")));
        },
      });
  }

  /** Approve and merge (FR-MERGE-03). The server checks permission and state; its message is shown. */
  approveChangeSet(job: Job): void {
    this.runChangeSetAction(
      job,
      (workspaceId, projectId) => this.api.approveChangeSet(workspaceId, projectId, job.id),
      t("chat.store.approveFailed"),
    );
  }

  /** Query the state of the PRs again (FR-CHAT-06). */
  refreshChangeSet(job: Job): void {
    this.runChangeSetAction(
      job,
      (workspaceId, projectId) => this.api.refreshChangeSet(workspaceId, projectId, job.id),
      t("chat.store.refreshFailed"),
    );
  }

  /** Conflict job (FR-MERGE-05): the new job opens in the thread. */
  resolveConflicts(job: Job): void {
    this.jobActionError.set(null);
    this.changeSetBusy.set(true);
    this.api
      .startConflictJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          this.changeSetBusy.set(false);
          this.upsertJob(created);
          this.openThread(created.threadRootMessageId);
        },
        error: (error: unknown) => {
          this.changeSetBusy.set(false);
          this.jobActionError.set(apiErrorMessage(error, t("chat.store.conflictJobFailed")));
        },
      });
  }

  private runChangeSetAction(
    job: Job,
    request: (workspaceId: string, projectId: string) => Observable<ChangeSet>,
    fallback: string,
  ): void {
    this.jobActionError.set(null);
    this.changeSetBusy.set(true);
    request(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.changeSetBusy.set(false);
          this.loadOpenJobDetailFor(job.id);
        },
        error: (error: unknown) => {
          this.changeSetBusy.set(false);
          this.jobActionError.set(apiErrorMessage(error, fallback));
          this.loadOpenJobDetailFor(job.id);
        },
      });
  }

  /** Reloads the detail if the job is still open. */
  private loadOpenJobDetailFor(jobId: string): void {
    if (this.openJob()?.id === jobId) {
      this.loadOpenJobDetail();
    }
  }

  private loadMain(): void {
    const chatId = this.chatId();
    this.api
      .listMessages(this.workspaceId, this.projectId, chatId === null ? {} : { chatId })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          if (this.chatId() !== chatId) {
            return;
          }
          this.messages.set(mergeMessages(response.messages, this.messages()));
          this.nextCursor.set(response.nextCursor);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("chat.store.chatLoadFailed")));
        },
      });
  }

  private loadThreadImages(): void {
    this.api
      .listThreadImages(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.threadImageList.update((current) => mergeThreadImages(response.images, current));
        },
        error: () => {
          // Without a preview the images stay visible in the thread.
        },
      });
  }

  private loadJobs(): void {
    this.api
      .listJobs(this.workspaceId, this.projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          for (const job of response.jobs) {
            this.upsertJob(job);
          }
        },
        error: () => {
          // Chips then only show "Task"; the thread loads details on demand.
        },
      });
  }

  private onMessageCreated(message: ChatMessage): void {
    // New messages of other chats do not belong here; a changed inherited message (fork) does.
    if (message.threadId === null && (message.chatId === this.chatId() || this.messages().some((existing) => existing.id === message.id))) {
      this.messages.update((current) => mergeMessages([message], current));
    } else if (message.threadId === this.openThreadId()) {
      this.threadMessages.update((current) => mergeMessages([message], current));
    } else {
      // Moved into another thread (the coordinator continues an earlier work there): it leaves the place shown here.
      this.threadMessages.update((current) => current.filter((existing) => existing.id !== message.id));
    }
    if (message.threadId !== null && this.messages().some((existing) => existing.id === message.id)) {
      this.messages.update((current) => current.filter((existing) => existing.id !== message.id));
    }
    const threadId = message.threadId;
    if (threadId !== null && message.attachments.length > 0) {
      const images = message.attachments.map((attachment): ThreadImage => ({ threadId, messageId: message.id, attachment }));
      this.threadImageList.update((current) => mergeThreadImages(images, current));
    }
    if (message.jobId !== null && this.jobById().get(message.jobId) === undefined) {
      this.fetchJob(message.jobId);
    }
    // An interim state from the agent appears at once on the job card in the main channel, without waiting for `jobUpdated`.
    const job = message.jobId === null ? undefined : this.jobById().get(message.jobId);
    if (job !== undefined) {
      const updated = withLatestReply(job, message);
      if (updated !== job) {
        this.jobs.update((current) => current.map((existing) => (existing.id === job.id ? updated : existing)));
      }
    }
  }

  private fetchJob(jobId: string): void {
    this.api
      .getJob(this.workspaceId, this.projectId, jobId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (job) => {
          this.upsertJob(job);
        },
        error: () => {
          // Without details the chip stays at "Task".
        },
      });
  }

  /** Loads the detail of the job in the open thread (change set, summary). */
  private loadOpenJobDetail(): void {
    const job = this.openJob();
    if (job === undefined) {
      return;
    }
    this.api
      .getJob(this.workspaceId, this.projectId, job.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          if (this.openJob()?.id === detail.id) {
            this.openJobDetail.set(detail);
          }
        },
        error: () => {
          // Without detail only the change set is missing; the thread stays usable.
        },
      });
  }

  private upsertJob(job: Job): void {
    this.jobs.update((current) => [...current.filter((existing) => existing.id !== job.id), job].sort((a, b) => a.number - b.number));
    if (this.openJob()?.id === job.id) {
      this.loadOpenJobDetail();
    }
  }
}

/**
 * Merges messages without duplicates, ascending by creation time. For the same ID the new version
 * (`incoming`) wins, so that e.g. the status of a question is up to date after a change.
 */
export function mergeMessages(incoming: readonly ChatMessage[], current: readonly ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const message of [...current, ...incoming]) {
    byId.set(message.id, message);
  }
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Adds thread images without duplicates (by image ID); the order stays the order of arrival. */
export function mergeThreadImages(incoming: readonly ThreadImage[], current: readonly ThreadImage[]): ThreadImage[] {
  const known = new Set(current.map((image) => image.attachment.id));
  return [...current, ...incoming.filter((image) => !known.has(image.attachment.id))];
}
