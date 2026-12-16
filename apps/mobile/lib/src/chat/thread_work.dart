import 'package:orca_mobile/src/api/models/jobs.dart';

/// The job that carries a thread's work: the thread's own job or its latest
/// continuation (the same agent continuing in the thread after a reply).
/// Status replies of the coordinator in a task's thread do not count.
Job latestThreadJob(Job root, Iterable<Job> threadJobs) {
  var latest = root;
  for (final job in threadJobs) {
    if (job.agentHandle == root.agentHandle && job.number > latest.number) {
      latest = job;
    }
  }
  return latest;
}

/// A reply in the thread continues this job: it is done or stopped (a
/// coordinator run whenever it is not active).
bool continuesOnReply(Job job) => job.coordinator
    ? !job.status.isActive
    : job.status == JobStatus.succeeded || job.status == JobStatus.cancelled;
