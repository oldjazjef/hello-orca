import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Texts and colors for jobs, change sets and plans (like `job-labels.ts` in the web app).
String jobStatusLabel(AppLocalizations l10n, JobStatus status) =>
    switch (status) {
      JobStatus.queued => l10n.jobQueued,
      JobStatus.assigned => l10n.jobAssigned,
      JobStatus.running => l10n.jobRunning,
      JobStatus.waitingForInput => l10n.jobWaitingForInput,
      JobStatus.succeeded => l10n.jobSucceeded,
      JobStatus.failed => l10n.jobFailed,
      JobStatus.cancelled => l10n.jobCancelled,
    };

Tone jobStatusTone(JobStatus status) => switch (status) {
  JobStatus.queued || JobStatus.cancelled => Tone.neutral,
  JobStatus.assigned || JobStatus.running => Tone.warning,
  JobStatus.waitingForInput => Tone.purple,
  JobStatus.succeeded => Tone.success,
  JobStatus.failed => Tone.danger,
};

final RegExp _leadingMentions = RegExp(r'^(\s*@[a-zA-Z0-9-]+)+\s*');

/// Short title of a job: the first line of the instruction without leading @mentions, at most 70 characters.
String jobTitle(Job job) {
  final line = job.instruction
      .split('\n')
      .first
      .replaceFirst(_leadingMentions, '')
      .trim();
  final text = line.isEmpty ? job.instruction.trim() : line;
  return text.length > 70 ? '${text.substring(0, 69)}…' : text;
}

/// Duration like “4 min” or “1 h 5 min”; `null` as long as the job has not started.
String? jobDuration(AppLocalizations l10n, Job job, DateTime now) {
  final started = job.startedAt;
  if (started == null) {
    return null;
  }
  final end = job.finishedAt ?? now;
  final minutes = end.difference(started).inMinutes;
  if (minutes < 1) {
    return l10n.durationUnderMinute;
  }
  if (minutes < 60) {
    return l10n.durationMinutes(minutes);
  }
  final rest = minutes % 60;
  final hours = minutes ~/ 60;
  return rest == 0
      ? l10n.durationHours(hours)
      : l10n.durationHoursMinutes(hours, rest);
}

String changeSetLabel(AppLocalizations l10n, ChangeSetStatus status) =>
    switch (status) {
      ChangeSetStatus.open => l10n.changeSetOpen,
      ChangeSetStatus.approved => l10n.changeSetApproved,
      ChangeSetStatus.merging => l10n.changeSetMerging,
      ChangeSetStatus.merged => l10n.changeSetMerged,
      ChangeSetStatus.partiallyMerged => l10n.changeSetPartiallyMerged,
      ChangeSetStatus.conflict => l10n.changeSetConflict,
      ChangeSetStatus.failed => l10n.changeSetFailed,
      ChangeSetStatus.closed => l10n.changeSetClosed,
    };

Tone changeSetTone(ChangeSetStatus status) => switch (status) {
  ChangeSetStatus.open => Tone.purple,
  ChangeSetStatus.approved || ChangeSetStatus.merging => Tone.warning,
  ChangeSetStatus.merged => Tone.success,
  ChangeSetStatus.partiallyMerged ||
  ChangeSetStatus.conflict ||
  ChangeSetStatus.failed => Tone.danger,
  ChangeSetStatus.closed => Tone.neutral,
};

/// Line of a repository in the change set: commits and whether they were pushed.
String repositoryNote(AppLocalizations l10n, JobRepository repository) {
  if (repository.commitCount == 0) {
    return repository.error == null ? l10n.repoNoChanges : '';
  }
  final commits = l10n.repoCommits(repository.commitCount);
  return repository.pushed ? commits : l10n.repoCommitsNotPushed(commits);
}

String planStatusLabel(AppLocalizations l10n, PlanStatus status) =>
    switch (status) {
      PlanStatus.proposed => l10n.planProposed,
      PlanStatus.approved => l10n.planApproved,
      PlanStatus.rejected => l10n.planRejected,
      PlanStatus.executing => l10n.planExecuting,
      PlanStatus.done => l10n.planDone,
      PlanStatus.failed => l10n.planFailed,
    };

Tone planStatusTone(PlanStatus status) => switch (status) {
  PlanStatus.proposed => Tone.purple,
  PlanStatus.approved || PlanStatus.executing => Tone.warning,
  PlanStatus.done => Tone.success,
  PlanStatus.rejected => Tone.neutral,
  PlanStatus.failed => Tone.danger,
};

/// State of a subtask in the plan.
String planTaskStatus(AppLocalizations l10n, PlanTaskView task) {
  final status = task.jobStatus;
  if (status == null) {
    return l10n.planTaskNotStarted;
  }
  final number = task.jobNumber == null ? '' : '#${task.jobNumber} · ';
  return '$number${jobStatusLabel(l10n, status)}';
}

/// State of a runner as a short word.
String runnerStateLabel(AppLocalizations l10n, RunnerState state) =>
    switch (state) {
      RunnerState.starting => l10n.runnerStarting,
      RunnerState.running => l10n.runnerRunning,
      RunnerState.stopped => l10n.runnerStopped,
      RunnerState.failed => l10n.runnerFailed,
    };
