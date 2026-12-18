import 'package:orca_mobile/src/api/models/jobs.dart';

/// Groups of the runs list, as in the web app's "Runs" sidebar: "Active" is working right now or needs you,
/// "Inactive" has been waiting long or has open work left (PR open, conflict, error), "Resolved" is done.
enum RunGroup { active, inactive, resolved }

/// Icon of a run.
enum RunIcon { running, attention, waiting, open, failed, done, cancelled }

/// A queued job counts as inactive rather than active after this time.
const Duration queuedActiveFor = Duration(hours: 1);

const Set<ChangeSetStatus> _openChangeSets = {
  ChangeSetStatus.open,
  ChangeSetStatus.approved,
  ChangeSetStatus.merging,
  ChangeSetStatus.partiallyMerged,
  ChangeSetStatus.conflict,
  ChangeSetStatus.failed,
};

/// A job in the runs list.
class RunItem {
  const RunItem({
    required this.job,
    required this.group,
    required this.icon,
    required this.attention,
    this.work,
    this.steps = 0,
  });

  /// The job the entry opens: the work itself or the step that needs attention most.
  final Job job;

  /// The work this entry stands for (the job started from the main chat); `null` = [job] itself.
  final Job? work;

  /// Sub-tasks folded into this entry (0 for a single job).
  final int steps;

  /// The job whose title names the entry.
  Job get titleJob => work ?? job;
  final RunGroup group;
  final RunIcon icon;

  /// Waiting on you: a reply in the thread, an agent sign-in, a change set to approve or an unhandled conflict.
  final bool attention;

  /// Time of the last change (end, start or creation).
  DateTime get lastChange => job.finishedAt ?? job.startedAt ?? job.createdAt;
}

/// Assigns a job to a group (like `runGroupOf` in the web app). [jobs] is needed for predecessors the job still waits
/// for. An archived flow counts as done unless the job is working right now.
RunGroup runGroupOf(Job job, Map<String, Job> jobs, DateTime now) {
  final group = _baseGroup(job, jobs, now);
  return group == RunGroup.inactive && job.flowArchivedAt != null
      ? RunGroup.resolved
      : group;
}

RunGroup _baseGroup(Job job, Map<String, Job> jobs, DateTime now) {
  if (job.closedAt != null) {
    return RunGroup.resolved;
  }
  switch (job.status) {
    case JobStatus.assigned:
    case JobStatus.running:
    case JobStatus.waitingForInput:
      return RunGroup.active;
    case JobStatus.queued:
      if (job.waitingForLogin != null) {
        return RunGroup.active;
      }
      final waitsForPredecessor = job.dependsOnJobIds.any((id) {
        final predecessor = jobs[id];
        return predecessor != null && predecessor.status != JobStatus.succeeded;
      });
      return waitsForPredecessor ||
              now.difference(job.createdAt) > queuedActiveFor
          ? RunGroup.inactive
          : RunGroup.active;
    case JobStatus.failed:
      return RunGroup.inactive;
    case JobStatus.succeeded:
      // A change set that waits for your decision needs you now, like a question.
      if (job.pendingDecision != null) {
        return RunGroup.active;
      }
      final changeSet = job.changeSetStatus;
      return changeSet != null && _openChangeSets.contains(changeSet)
          ? RunGroup.inactive
          : RunGroup.resolved;
    case JobStatus.cancelled:
      return RunGroup.resolved;
  }
}

RunIcon _iconOf(Job job, RunGroup group, {required bool attention}) {
  if (attention) {
    return RunIcon.attention;
  }
  switch (group) {
    case RunGroup.active:
      return job.status == JobStatus.queued ? RunIcon.waiting : RunIcon.running;
    case RunGroup.inactive:
      if (job.status == JobStatus.failed ||
          job.changeSetStatus == ChangeSetStatus.conflict ||
          job.changeSetStatus == ChangeSetStatus.failed) {
        return RunIcon.failed;
      }
      return job.status == JobStatus.queued ? RunIcon.waiting : RunIcon.open;
    case RunGroup.resolved:
      return switch (job.status) {
        JobStatus.cancelled => RunIcon.cancelled,
        JobStatus.failed => RunIcon.failed,
        _ => RunIcon.done,
      };
  }
}

/// Only the newest attempt of each job number (a retry replaces the earlier attempt in the list).
List<Job> latestAttempts(Iterable<Job> jobs) {
  final byNumber = <int, Job>{};
  for (final job in jobs) {
    final known = byNumber[job.number];
    if (known == null || job.attempt > known.attempt) {
      byNumber[job.number] = job;
    }
  }
  return byNumber.values.toList();
}

/// The jobs of a project in the three groups. A work is one entry: its sub-tasks (jobs whose work is in the list)
/// are folded into it, and the entry takes the state of the member that needs attention most. Active: needs you
/// first, then running, then queued, oldest first; the other groups: most recent change first.
Map<RunGroup, List<RunItem>> runGroups(Iterable<Job> jobs, DateTime now) {
  final latest = latestAttempts(jobs);
  final byId = <String, Job>{for (final job in jobs) job.id: job};
  final latestIds = {for (final job in latest) job.id};
  bool folded(Job job) =>
      job.workJobId != null && latestIds.contains(job.workJobId);
  final subTasks = <String, List<Job>>{};
  for (final job in latest) {
    if (folded(job)) {
      (subTasks[job.workJobId!] ??= <Job>[]).add(job);
    }
  }
  final groups = <RunGroup, List<RunItem>>{
    for (final group in RunGroup.values) group: <RunItem>[],
  };
  for (final work in latest) {
    if (folded(work)) {
      continue;
    }
    final steps = subTasks[work.id] ?? const <Job>[];
    final items = [work, ...steps].map((job) => _itemOf(job, byId, now));
    final lead = items.reduce(
      (best, item) => _itemRank(item) < _itemRank(best) ? item : best,
    );
    groups[lead.group]!.add(
      RunItem(
        job: lead.job,
        group: lead.group,
        icon: lead.icon,
        attention: lead.attention,
        work: steps.isEmpty ? null : work,
        steps: steps.length,
      ),
    );
  }
  groups[RunGroup.active]!.sort((a, b) {
    final byRank = _activeRank(a) - _activeRank(b);
    return byRank != 0 ? byRank : a.job.createdAt.compareTo(b.job.createdAt);
  });
  for (final group in [RunGroup.inactive, RunGroup.resolved]) {
    groups[group]!.sort((a, b) => b.lastChange.compareTo(a.lastChange));
  }
  return groups;
}

RunItem _itemOf(Job job, Map<String, Job> byId, DateTime now) {
  final group = runGroupOf(job, byId, now);
  final attention =
      group == RunGroup.active &&
      (job.status == JobStatus.waitingForInput ||
          job.waitingForLogin != null ||
          job.pendingDecision != null);
  return RunItem(
    job: job,
    group: group,
    icon: _iconOf(job, group, attention: attention),
    attention: attention,
  );
}

int _activeRank(RunItem item) => item.attention
    ? 0
    : item.job.status == JobStatus.queued
    ? 2
    : 1;

/// Which member of a work leads its entry: active before inactive before resolved; within, attention first.
int _itemRank(RunItem item) =>
    switch (item.group) {
      RunGroup.active => 0,
      RunGroup.inactive => 10,
      RunGroup.resolved => 20,
    } +
    _activeRank(item);
