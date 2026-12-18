import { formatDate, formatDateTime, formatTime, t } from "../i18n/i18n";
import { splitInstruction } from "./markdown";
import type { PillVariant } from "../ui/pill";
import { type ChangeSetStatus, type ChatMessage, type Job, type JobRepository, type JobStatus, type PendingDecision, isActiveJobStatus } from "@orca/protocol";

/** Status labels in the active language (getters, so every read follows a language change). */
export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  get queued() {
    return t("chat.job.status.queued");
  },
  get assigned() {
    return t("chat.job.status.assigned");
  },
  get running() {
    return t("chat.job.status.running");
  },
  get waiting_for_input() {
    return t("chat.job.status.waitingForInput");
  },
  get succeeded() {
    return t("chat.job.status.succeeded");
  },
  get failed() {
    return t("chat.job.status.failed");
  },
  get cancelled() {
    return t("chat.job.status.cancelled");
  },
};

/** What a job's status display shows: text and colour. */
export interface JobStatusDisplay {
  readonly label: string;
  readonly variant: PillVariant;
}

/**
 * Status display of a job for humans. A successful run is only done once its changes land: if its change set has a
 * conflict or the merge failed, the display shows that instead of "Succeeded"; if it waits for your approval, it says so.
 */
export function jobStatusDisplay(job: {
  readonly status: JobStatus;
  readonly changeSetStatus: ChangeSetStatus | null;
  /** Missing for sources without this field (plan tasks); then a waiting job counts as plainly waiting. */
  readonly usageLimitUntil?: string | null;
  /** Closed by the coordinator; missing for sources without this field (plan tasks). */
  readonly closedAt?: string | null;
  /** Decision that waits for a human; missing for sources without this field (plan tasks, schedules). */
  readonly pendingDecision?: PendingDecision | null;
}): JobStatusDisplay {
  // Closed means done, replaced or superseded: no error or conflict that needs attention any more.
  if (job.closedAt !== undefined && job.closedAt !== null) {
    return { label: t("chat.job.status.closed"), variant: "neutral" };
  }
  if (job.status === "queued" && job.usageLimitUntil !== undefined && job.usageLimitUntil !== null) {
    return { label: t("chat.job.status.waitingForUsage"), variant: "warning" };
  }
  if (job.status === "succeeded" && job.pendingDecision === "approval") {
    return { label: t("chat.job.status.awaitingApproval"), variant: "purple" };
  }
  if (job.status === "succeeded" && job.changeSetStatus !== null) {
    switch (job.changeSetStatus) {
      case "conflict":
        return { label: t("chat.job.status.conflict"), variant: "danger" };
      case "failed":
        return { label: t("chat.job.status.mergeFailed"), variant: "danger" };
      case "closed":
        return { label: t("chat.job.status.prClosed"), variant: "neutral" };
      case "partially_merged":
        return { label: t("chat.job.status.partiallyMerged"), variant: "warning" };
      case "approved":
      case "merging":
        return { label: t("chat.job.status.merging"), variant: "warning" };
      case "merged":
        return { label: t("chat.job.status.merged"), variant: "success" };
      case "open":
        break;
    }
  }
  return { label: JOB_STATUS_LABELS[job.status], variant: jobStatusVariant(job.status) };
}

/** Job number, with the attempt from the second attempt on: `#142` or `#142 (attempt 2)`. */
export function jobNumberLabel(job: Pick<Job, "number"> & Partial<Pick<Job, "attempt">>): string {
  const attempt = job.attempt ?? 1;
  return attempt > 1 ? t("chat.job.numberAttempt", { number: job.number, attempt }) : `#${String(job.number)}`;
}

/** Short form for the chip in the chat, e.g. `#142 · Running`, `#142 · Conflict` or `#142 (attempt 2) · Running`. */
export function jobChipText(job: Pick<Job, "number" | "status" | "changeSetStatus"> & Partial<Pick<Job, "attempt" | "usageLimitUntil" | "closedAt" | "pendingDecision">>): string {
  return `${jobNumberLabel(job)} · ${jobStatusDisplay(job).label}`;
}

/**
 * When a job waiting for usage allowance resumes, in the browser's local time: "Resumes at 15:04", on another day
 * "Resumes on 9/12 at 15:04". `undefined` if the job is not waiting for usage allowance.
 */
export function usageLimitText(job: Pick<Job, "usageLimitUntil">, now: number): string | undefined {
  if (job.usageLimitUntil === null) {
    return undefined;
  }
  const date = new Date(job.usageLimitUntil);
  const time = formatTime(date);
  if (date.toDateString() === new Date(now).toDateString()) {
    return t("chat.job.resumeAt", { time });
  }
  const day = formatDate(date, { day: "numeric", month: "numeric" });
  return t("chat.job.resumeOn", { day, time });
}

/** Reassigning (FR-KOOR-04) is only possible for waiting jobs, not for coordinator runs. */
export function canRetargetJob(job: Pick<Job, "status" | "coordinator">): boolean {
  return job.status === "queued" && !job.coordinator;
}

export function canCancelJob(job: Pick<Job, "status">): boolean {
  return isActiveJobStatus(job.status);
}

/** Retrying (FR-JOB-10) is possible for failed and cancelled jobs; the server checks whether the user may. */
export function canRetryJob(job: Pick<Job, "status">): boolean {
  return job.status === "failed" || job.status === "cancelled";
}

/** One line of the change set (FR-MERGE-02): note, link to the PR or comparison, and error. */
export interface ChangeSetEntry {
  readonly note: string;
  readonly link: { readonly label: string; readonly url: string } | undefined;
  readonly error: string | undefined;
}

export function changeSetEntry(repository: JobRepository): ChangeSetEntry {
  const link =
    repository.pullRequestUrl !== null
      ? { label: t("chat.changeSet.openPullRequest"), url: repository.pullRequestUrl }
      : repository.compareUrl !== null
        ? { label: t("chat.changeSet.openCompare"), url: repository.compareUrl }
        : undefined;
  return { note: changeNote(repository), link, error: repository.error ?? undefined };
}

function changeNote(repository: JobRepository): string {
  if (repository.commitCount === 0) {
    return repository.error === null ? t("chat.changeSet.noChanges") : "";
  }
  const commits = repository.commitCount === 1 ? t("chat.changeSet.commitOne") : t("chat.changeSet.commitMany", { count: repository.commitCount });
  return repository.pushed ? commits : t("chat.changeSet.notPushed", { commits });
}

/** Colour of a job's status display. */
export function jobStatusVariant(status: JobStatus): PillVariant {
  switch (status) {
    case "queued":
    case "cancelled":
      return "neutral";
    case "assigned":
    case "running":
      return "warning";
    case "waiting_for_input":
      return "purple";
    case "succeeded":
      return "success";
    case "failed":
      return "danger";
  }
}

/** Short title of a job: the first line of the task without leading @mentions, at most 70 characters. */
export function jobTitle(job: Pick<Job, "instruction">): string {
  const text = job.instruction.trim().replace(/^(\s*@[a-zA-Z0-9-]+)+\s*/, "");
  return splitInstruction(text === "" ? job.instruction : text, 70).title;
}

/** Duration as "4 min" or "1 h 5 min"; `undefined` while the job has not started. */
export function jobDuration(job: Pick<Job, "startedAt" | "finishedAt">, now: number): string | undefined {
  if (job.startedAt === null) {
    return undefined;
  }
  const end = job.finishedAt === null ? now : Date.parse(job.finishedAt);
  const minutes = Math.max(0, Math.round((end - Date.parse(job.startedAt)) / 60_000));
  if (minutes < 1) {
    return t("chat.job.durationLessThanMinute");
  }
  if (minutes < 60) {
    return t("chat.job.durationMinutes", { minutes });
  }
  const rest = minutes % 60;
  const hours = Math.floor(minutes / 60);
  return rest === 0 ? t("chat.job.durationHours", { hours }) : t("chat.job.durationHoursMinutes", { hours, minutes: rest });
}

/** Timestamp for lists: only the time of day today, otherwise date and time. */
export function jobStartedLabel(job: Pick<Job, "startedAt" | "createdAt">, now: number): string {
  const date = new Date(job.startedAt ?? job.createdAt);
  const sameDay = date.toDateString() === new Date(now).toDateString();
  return sameDay
    ? formatTime(date)
    : formatDateTime(date, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * What the job card in the main channel shows under the title while the job runs: where the work stands and what the
 * agent is working on. `undefined` for finished jobs.
 */
export function jobProgressText(
  job: Pick<Job, "status" | "queueReason" | "hostName" | "activity" | "agentName" | "usageLimitUntil"> & Partial<Pick<Job, "chainHeld">>,
  now: number = Date.now(),
): string | undefined {
  switch (job.status) {
    case "queued": {
      if (job.chainHeld === true) {
        return t("chat.job.progress.chainHeld");
      }
      // For the usage limit the local resume time counts, not the reason with the server's UTC time.
      const resume = usageLimitText(job, now);
      if (resume !== undefined) {
        return t("chat.job.progress.waitingForUsage", { resume, agent: job.agentName });
      }
      if (job.queueReason === null) {
        return t("chat.job.progress.waitingForRunner", { agent: job.agentName });
      }
      return job.queueReason.startsWith("Waiting") ? job.queueReason : t("chat.job.progress.waitingReason", { reason: job.queueReason });
    }
    case "assigned":
      return job.hostName === null ? t("chat.job.progress.starting", { agent: job.agentName }) : t("chat.job.progress.startingOn", { agent: job.agentName, host: job.hostName });
    case "running":
      return job.activity ?? t("chat.job.progress.readingUp", { agent: job.agentName });
    case "waiting_for_input":
      return t("chat.job.progress.waitingForReply");
    case "succeeded":
    case "failed":
    case "cancelled":
      return undefined;
  }
}

/**
 * The job with `message` as its latest reply, if it is a newer agent message in its thread (excluding plan messages
 * and questions, which appear as their own card in the main chat); otherwise the same job.
 */
export function withLatestReply(job: Job, message: ChatMessage): Job {
  const isReply = message.kind === "agent" && message.jobId === job.id && message.threadId === job.threadRootMessageId && message.planId === null && message.question === null;
  if (!isReply || (job.latestReply !== null && job.latestReply.createdAt > message.createdAt)) {
    return job;
  }
  return { ...job, latestReply: { messageId: message.id, body: message.body, createdAt: message.createdAt } };
}

/**
 * The job that carries a thread's work: the thread's own job or its latest continuation (the same agent continuing in
 * the thread after a reply). Status replies of the coordinator in a task's thread do not count.
 */
export function latestThreadJob(root: Job, threadJobs: readonly Job[]): Job {
  return threadJobs.reduce((latest, job) => (job.agentHandle === root.agentHandle && job.number > latest.number ? job : latest), root);
}

/** A reply in the thread continues this job: it is done or stopped (a coordinator run whenever it is not active). */
export function continuesOnReply(job: Job): boolean {
  return job.coordinator ? !isActiveJobStatus(job.status) : job.status === "succeeded" || job.status === "cancelled";
}
