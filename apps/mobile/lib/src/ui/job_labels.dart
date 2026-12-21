import 'package:intl/intl.dart';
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

/// What a job's status display shows: text and color.
typedef JobStatusDisplay = ({String label, Tone tone});

/// Status display of a job for humans (like `jobStatusDisplay` in the web app). A successful run is only
/// done once its changes arrive: a conflict or failed merge replaces "Succeeded", and so does a change set that
/// waits for your approval.
JobStatusDisplay jobStatusDisplay(AppLocalizations l10n, Job job) {
  if (job.closedAt != null) {
    return (label: l10n.jobClosed, tone: Tone.neutral);
  }
  if (job.status == JobStatus.queued && job.usageLimitUntil != null) {
    return (label: l10n.jobWaitingForUsage, tone: Tone.warning);
  }
  if (job.status == JobStatus.succeeded &&
      job.pendingDecision == PendingDecision.approval) {
    return (label: l10n.jobAwaitingApproval, tone: Tone.purple);
  }
  final changeSet = job.changeSetStatus;
  if (job.status == JobStatus.succeeded && changeSet != null) {
    final JobStatusDisplay? display = switch (changeSet) {
      ChangeSetStatus.conflict => (
        label: l10n.changeSetConflict,
        tone: Tone.danger,
      ),
      ChangeSetStatus.failed => (
        label: l10n.changeSetFailed,
        tone: Tone.danger,
      ),
      ChangeSetStatus.closed => (label: l10n.jobPrClosed, tone: Tone.neutral),
      ChangeSetStatus.partiallyMerged => (
        label: l10n.changeSetPartiallyMerged,
        tone: Tone.warning,
      ),
      ChangeSetStatus.approved || ChangeSetStatus.merging => (
        label: l10n.changeSetMerging,
        tone: Tone.warning,
      ),
      ChangeSetStatus.merged => (
        label: l10n.changeSetMerged,
        tone: Tone.success,
      ),
      ChangeSetStatus.open => null,
    };
    if (display != null) {
      return display;
    }
  }
  return (
    label: jobStatusLabel(l10n, job.status),
    tone: jobStatusTone(job.status),
  );
}

/// Number of the job, from the second attempt with the attempt: `#142` or `#142 (attempt 2)`.
String jobNumberLabel(AppLocalizations l10n, Job job) => job.attempt > 1
    ? l10n.jobNumberAttempt(job.number, job.attempt)
    : '#${job.number}';

String _two(int value) => value.toString().padLeft(2, '0');

/// When a job that waits for usage continues, in local time: "Resumes at 15:04", on another day
/// "Resumes on 12/9 at 15:04". `null` if the job is not waiting for usage.
String? usageLimitText(AppLocalizations l10n, Job job, DateTime now) {
  final until = job.usageLimitUntil?.toLocal();
  if (until == null) {
    return null;
  }
  final local = now.toLocal();
  final time = '${_two(until.hour)}:${_two(until.minute)}';
  final sameDay =
      until.year == local.year &&
      until.month == local.month &&
      until.day == local.day;
  return sameDay ? l10n.usageResumeAt(time) : l10n.usageResumeOn(until, time);
}

/// What the job card shows below the title while the job is running: where the work stands and what the agent is
/// working on. `null` for finished jobs.
String? jobProgressText(AppLocalizations l10n, Job job, DateTime now) {
  switch (job.status) {
    case JobStatus.queued:
      final resume = usageLimitText(l10n, job, now);
      if (resume != null) {
        return l10n.progressWaitingForUsage(resume, job.agentName);
      }
      final reason = job.queueReason;
      if (reason == null) {
        return l10n.progressQueuedNew(job.agentName);
      }
      return reason.startsWith('Waiting') || reason.startsWith('Wartet')
          ? reason
          : l10n.progressWaitingReason(reason);
    case JobStatus.assigned:
      final host = job.hostName;
      return host == null
          ? l10n.progressStarting(job.agentName)
          : l10n.progressStartingOnHost(job.agentName, host);
    case JobStatus.running:
      return job.activity ?? l10n.progressGettingUpToSpeed(job.agentName);
    case JobStatus.waitingForInput:
      return l10n.progressWaitingForReply;
    case JobStatus.succeeded || JobStatus.failed || JobStatus.cancelled:
      return null;
  }
}

/// Title and rest of a task (like `splitInstruction` in the web app): the first line without Markdown characters if
/// it is short enough, otherwise its first sentence (shortened if necessary) and the whole text as the rest.
({String title, String rest}) splitInstruction(
  String instruction, {
  int maxTitle = 90,
}) {
  final text = instruction.replaceAll(RegExp(r'\r\n?'), '\n').trim();
  final newline = text.indexOf('\n');
  final firstLine = (newline == -1 ? text : text.substring(0, newline))
      .replaceFirst(RegExp(r'^#+\s*'), '')
      .replaceAll(RegExp(r'\*\*|__|`'), '')
      .replaceFirst(RegExp(r':$'), '')
      .trim();
  if (firstLine.length <= maxTitle) {
    return (
      title: firstLine,
      rest: newline == -1 ? '' : text.substring(newline + 1).trim(),
    );
  }
  final sentence =
      RegExp(r'^(.+?[.!?])(\s|$)').firstMatch(firstLine)?.group(1) ?? firstLine;
  final title = sentence.length <= maxTitle
      ? sentence
      : '${sentence.substring(0, maxTitle - 1).trimRight()}…';
  return (title: title, rest: text);
}

final RegExp _leadingMentions = RegExp(r'^(\s*@[a-zA-Z0-9-]+)+\s*');

/// Short title of a job: the first line of the instruction without leading @mentions, at most 70 characters.
String jobTitle(Job job) {
  final text = job.instruction.trim().replaceFirst(_leadingMentions, '');
  return splitInstruction(
    text.isEmpty ? job.instruction : text,
    maxTitle: 70,
  ).title;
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

/// Result of the verify loop for humans ("green after 1 repair round: pnpm test"); `null` if nothing was checked.
String? verifyText(AppLocalizations l10n, JobVerify? verify) {
  if (verify == null) {
    return null;
  }
  final command = verify.command ?? '–';
  if (!verify.ok) {
    return l10n.checksRed(verify.repairRounds, command);
  }
  return verify.repairRounds == 0
      ? l10n.checksGreen(command)
      : l10n.checksGreenRounds(verify.repairRounds, command);
}

/// Cost in US dollars, two decimals (three below one cent): "$0.42".
String _costText(double cost) =>
    '\$${cost.toStringAsFixed(cost < 0.01 && cost > 0 ? 3 : 2)}';

/// Usage of a job, like `formatUsage` of the web app: "$0.42 · 120,000 tokens in (92% from cache, 8,000 written to
/// cache), 3,210 out".
String usageText(AppLocalizations l10n, JobUsage usage) {
  final number = NumberFormat.decimalPattern(l10n.localeName);
  final allInput = usage.inputTokens + usage.cacheTokens;
  final input = number.format(allInput);
  final output = number.format(usage.outputTokens);
  final written = usage.cacheWriteTokens;
  final String tokens;
  if (written == null) {
    tokens = l10n.usageTokens(input, output);
  } else {
    final read = usage.cacheTokens > written ? usage.cacheTokens - written : 0;
    final percent = allInput == 0 ? 0 : (read * 100 / allInput).round();
    tokens = l10n.usageTokensCached(
      input,
      percent,
      number.format(written),
      output,
    );
  }
  final cost = usage.costUsd;
  return cost == null ? tokens : '${_costText(cost)} · $tokens';
}
