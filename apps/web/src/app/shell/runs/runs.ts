import type { ChangeSetStatus, SidebarJob, SidebarPullRequest } from "@orca/protocol";
import { t } from "../../i18n/i18n";
import { jobProgressText, jobStatusDisplay, jobTitle } from "../../chat/job-labels";
import { type AttentionSettingsValue, DEFAULT_ATTENTION_SETTINGS, decisionCounts } from "../../attention/attention-settings";

/**
 * Groups of the «Runs» sidebar, as in Claude: «Active» is working right now or needs you, «Inactive» has been waiting
 * long or has open work left (PR open, conflict, error), «Resolved» is done.
 */
export type RunGroupKey = "active" | "inactive" | "resolved";

/** Icon of an entry. */
export type RunIcon = "running" | "attention" | "waiting" | "open" | "failed" | "done" | "cancelled";

export interface RunItem {
  readonly job: SidebarJob;
  readonly group: RunGroupKey;
  readonly icon: RunIcon;
  /** Waiting on you: a reply in the thread, an agent sign-in, or (per settings) a change set to approve or a conflict. */
  readonly attention: boolean;
  readonly badge: string | undefined;
  readonly title: string;
  /** Project · agent #number. */
  readonly meta: string;
  /** One status line: activity, what the job waits for or how it ended. */
  readonly detail: string;
  /** Active: running time; otherwise how long ago the last change was. */
  readonly time: string;
  readonly pullRequests: readonly SidebarPullRequest[];
  /** Sub-tasks of the work shown in this entry (0 for a single job). */
  readonly steps: number;
}

export interface RunGroup {
  readonly key: RunGroupKey;
  readonly label: string;
  readonly items: readonly RunItem[];
}

/** Group labels in the active language (read lazily, so they follow language changes). */
export const RUN_GROUP_LABELS: Record<RunGroupKey, string> = {
  get active() {
    return t("shell.runs.group.active");
  },
  get inactive() {
    return t("shell.runs.group.inactive");
  },
  get resolved() {
    return t("shell.runs.group.resolved");
  },
};

/** A queued job counts as inactive rather than active after this time. */
export const QUEUED_ACTIVE_MS = 60 * 60 * 1000;

const OPEN_CHANGE_SETS: readonly ChangeSetStatus[] = ["open", "approved", "merging", "partially_merged", "conflict", "failed"];

/**
 * Applies a `jobUpdated` event: replaces the job (its pull requests stay until the list reloads) or appends it. A new
 * attempt replaces older attempts of the same number.
 */
export function applyRunUpdate(list: readonly SidebarJob[], job: Omit<SidebarJob, "pullRequests">): readonly SidebarJob[] {
  const previous = list.find((entry) => entry.id === job.id);
  const rest = list.filter((entry) => entry.id !== job.id && !(entry.projectId === job.projectId && entry.number === job.number && entry.attempt < job.attempt));
  const olderAttemptKnown = list.some((entry) => entry.projectId === job.projectId && entry.number === job.number && entry.attempt > job.attempt);
  if (olderAttemptKnown) {
    return list;
  }
  return [...rest, { ...job, pullRequests: previous?.pullRequests ?? [] }];
}

/**
 * Assigns a job to a group. `jobs` is needed for predecessors the job still waits for. An archived flow counts as done
 * unless the job is working right now.
 */
export function runGroupOf(job: SidebarJob, jobs: ReadonlyMap<string, SidebarJob>, now: number, settings: AttentionSettingsValue = DEFAULT_ATTENTION_SETTINGS): RunGroupKey {
  const group = baseGroup(job, jobs, now, settings);
  return group === "inactive" && job.flowArchivedAt !== null ? "resolved" : group;
}

function baseGroup(job: SidebarJob, jobs: ReadonlyMap<string, SidebarJob>, now: number, settings: AttentionSettingsValue): RunGroupKey {
  if (job.closedAt !== null) {
    return "resolved";
  }
  switch (job.status) {
    case "assigned":
    case "running":
    case "waiting_for_input":
      return "active";
    case "queued": {
      if (job.waitingForLogin !== null) {
        return "active";
      }
      const waitsForPredecessor = job.dependsOnJobIds.some((id) => {
        const predecessor = jobs.get(id);
        return predecessor !== undefined && predecessor.status !== "succeeded";
      });
      return waitsForPredecessor || now - Date.parse(job.createdAt) > QUEUED_ACTIVE_MS ? "inactive" : "active";
    }
    case "failed":
      return "inactive";
    case "succeeded":
      // A change set that waits for your decision needs you now, like a question.
      if (decisionCounts(job.pendingDecision, settings)) {
        return "active";
      }
      return job.changeSetStatus !== null && OPEN_CHANGE_SETS.includes(job.changeSetStatus) ? "inactive" : "resolved";
    case "cancelled":
      return "resolved";
  }
}

/**
 * The three groups with their entries. A work is one entry: its sub-tasks (jobs whose work is in the list) are folded
 * into it, and the entry takes the state of the job that needs attention most (it then links to that job). Jobs of
 * unknown projects (e.g. just deleted) are dropped.
 */
export function runGroups(
  jobs: readonly SidebarJob[],
  projectNames: ReadonlyMap<string, string>,
  now: number,
  settings: AttentionSettingsValue = DEFAULT_ATTENTION_SETTINGS,
): readonly RunGroup[] {
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const subTasks = new Map<string, SidebarJob[]>();
  for (const job of jobs) {
    if (job.workJobId !== null && byId.has(job.workJobId)) {
      subTasks.set(job.workJobId, [...(subTasks.get(job.workJobId) ?? []), job]);
    }
  }
  const buckets: Record<RunGroupKey, RunItem[]> = { active: [], inactive: [], resolved: [] };
  for (const job of jobs) {
    const projectName = projectNames.get(job.projectId);
    if (projectName === undefined || (job.workJobId !== null && byId.has(job.workJobId))) {
      continue;
    }
    const steps = subTasks.get(job.id) ?? [];
    const items = [job, ...steps].map((member) => {
      const group = runGroupOf(member, byId, now, settings);
      return runItem(member, group, projectName, now, settings);
    });
    const lead = items.reduce((best, item) => (itemRank(item) < itemRank(best) ? item : best));
    const pullRequests = [...new Map(items.flatMap((item) => item.pullRequests).map((pr) => [pr.url, pr])).values()];
    const meta = steps.length === 0 ? lead.meta : `${lead.meta} · ${steps.length === 1 ? t("shell.runs.stepsOne") : t("shell.runs.steps", { count: steps.length })}`;
    buckets[lead.group].push({ ...lead, title: jobTitle(job), meta, pullRequests, steps: steps.length });
  }
  buckets.active.sort((a, b) => activeRank(a) - activeRank(b) || a.job.createdAt.localeCompare(b.job.createdAt));
  buckets.inactive.sort((a, b) => lastChange(b.job) - lastChange(a.job));
  buckets.resolved.sort((a, b) => lastChange(b.job) - lastChange(a.job));
  return (["active", "inactive", "resolved"] as const).map((key) => ({ key, label: RUN_GROUP_LABELS[key], items: buckets[key] }));
}

/** Short duration: «< 1 min», «4 min», «3 h», «8 d». */
export function compactDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) {
    return t("shell.runs.duration.lessThanMinute");
  }
  if (minutes < 60) {
    return t("shell.runs.duration.minutes", { count: minutes });
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? t("shell.runs.duration.hours", { count: hours }) : t("shell.runs.duration.days", { count: Math.floor(hours / 24) });
}

function runItem(job: SidebarJob, group: RunGroupKey, projectName: string, now: number, settings: AttentionSettingsValue): RunItem {
  const decision = decisionCounts(job.pendingDecision, settings) ? job.pendingDecision : null;
  const attention = group === "active" && (job.status === "waiting_for_input" || job.waitingForLogin !== null || decision !== null);
  return {
    job,
    group,
    icon: runIcon(job, group, attention),
    attention,
    badge:
      job.waitingForLogin !== null
        ? t("shell.runs.badge.login")
        : decision === "approval"
          ? t("shell.runs.badge.approval")
          : decision === "conflict"
            ? t("shell.runs.badge.conflict")
            : attention
              ? t("shell.runs.badge.attention")
              : undefined,
    title: jobTitle(job),
    meta: `${projectName} · ${job.coordinator ? t("shell.runs.coordinator") : job.agentName} #${String(job.number)}`,
    detail: decision === "approval" ? t("shell.runs.detail.approvalNeeded") : decision === "conflict" ? t("shell.runs.detail.conflictNeeded") : runDetail(job, group, now),
    time: group === "active" && decision === null ? compactDuration(now - Date.parse(job.startedAt ?? job.createdAt)) : t("shell.runs.ago", { duration: compactDuration(now - lastChange(job)) }),
    pullRequests: job.pullRequests,
    steps: 0,
  };
}

function runIcon(job: SidebarJob, group: RunGroupKey, attention: boolean): RunIcon {
  if (attention) {
    return "attention";
  }
  if (group === "active") {
    return job.status === "queued" ? "waiting" : "running";
  }
  if (group === "inactive") {
    return job.status === "failed" || job.changeSetStatus === "conflict" || job.changeSetStatus === "failed" ? "failed" : job.status === "queued" ? "waiting" : "open";
  }
  return job.status === "cancelled" ? "cancelled" : job.status === "failed" ? "failed" : "done";
}

function runDetail(job: SidebarJob, group: RunGroupKey, now: number): string {
  if (job.waitingForLogin !== null) {
    return t("shell.runs.detail.loggedOut", { host: job.waitingForLogin.hostName });
  }
  if (job.status === "waiting_for_input" && job.closedAt === null) {
    return t("shell.runs.detail.replyNeeded");
  }
  if (group === "resolved" && job.closedAt !== null) {
    return job.closeReason === null || job.closeReason === "" ? t("shell.runs.detail.closed") : t("shell.runs.detail.closedWithReason", { reason: job.closeReason });
  }
  const progress = jobProgressText(job, now);
  if (progress !== undefined) {
    return progress;
  }
  if (job.status === "failed") {
    return job.error === null ? t("shell.runs.detail.failed") : t("shell.runs.detail.failedWithError", { error: job.error });
  }
  if (job.status === "succeeded" && job.changeSetStatus === "open") {
    return t("shell.runs.detail.prOpen");
  }
  return jobStatusDisplay(job).label;
}

/** Which member of a work leads its entry: active before inactive before resolved; within, attention first. */
function itemRank(item: RunItem): number {
  const group = item.group === "active" ? 0 : item.group === "inactive" ? 10 : 20;
  return group + activeRank(item);
}

function activeRank(item: RunItem): number {
  return item.attention ? 0 : item.job.status === "queued" ? 2 : 1;
}

function lastChange(job: SidebarJob): number {
  return Date.parse(job.finishedAt ?? job.startedAt ?? job.createdAt);
}
