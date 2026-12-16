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
  });

  final Job job;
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

/// The jobs of a project in the three groups. Active: needs you first, then running, then queued, oldest first;
/// the other groups: most recent change first.
Map<RunGroup, List<RunItem>> runGroups(Iterable<Job> jobs, DateTime now) {
  final latest = latestAttempts(jobs);
  final byId = <String, Job>{for (final job in jobs) job.id: job};
  final groups = <RunGroup, List<RunItem>>{
    for (final group in RunGroup.values) group: <RunItem>[],
  };
  for (final job in latest) {
    final group = runGroupOf(job, byId, now);
    final attention =
        group == RunGroup.active &&
        (job.status == JobStatus.waitingForInput ||
            job.waitingForLogin != null ||
            job.pendingDecision != null);
    groups[group]!.add(
      RunItem(
        job: job,
        group: group,
        icon: _iconOf(job, group, attention: attention),
        attention: attention,
      ),
    );
  }
  int activeRank(RunItem item) => item.attention
      ? 0
      : item.job.status == JobStatus.queued
      ? 2
      : 1;
  groups[RunGroup.active]!.sort((a, b) {
    final byRank = activeRank(a) - activeRank(b);
    return byRank != 0 ? byRank : a.job.createdAt.compareTo(b.job.createdAt);
  });
  for (final group in [RunGroup.inactive, RunGroup.resolved]) {
    groups[group]!.sort((a, b) => b.lastChange.compareTo(a.lastChange));
  }
  return groups;
}
