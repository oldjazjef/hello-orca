import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Status of a job (`JobStatus`).
enum JobStatus {
  queued('queued'),
  assigned('assigned'),
  running('running'),
  waitingForInput('waiting_for_input'),
  succeeded('succeeded'),
  failed('failed'),
  cancelled('cancelled');

  const JobStatus(this.wire);

  final String wire;

  static JobStatus fromWire(String value) =>
      enumFromWire(values, value, 'JobStatus', (status) => status.wire);

  /// Not finished yet (`ACTIVE_JOB_STATUSES` on the server).
  bool get isActive =>
      this == queued ||
      this == assigned ||
      this == running ||
      this == waitingForInput;
}

/// Reasoning effort of an agent (`AgentEffort`); the CLI's default is `null`.
const agentEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];

/// Costs and tokens of a job (`JobUsage`).
class JobUsage {
  const JobUsage({
    required this.costUsd,
    required this.inputTokens,
    required this.outputTokens,
    required this.cacheTokens,
    required this.cacheWriteTokens,
  });

  /// `null` for jobs without usage and for older or unknown shapes.
  static JobUsage? tryFromJson(Object? json) => switch (json) {
    {
      'costUsd': num? costUsd,
      'inputTokens': int inputTokens,
      'outputTokens': int outputTokens,
      'cacheTokens': int cacheTokens,
    } =>
      JobUsage(
        costUsd: costUsd?.toDouble(),
        inputTokens: inputTokens,
        outputTokens: outputTokens,
        cacheTokens: cacheTokens,
        cacheWriteTokens: switch (json['cacheWriteTokens']) {
          int written => written,
          _ => null,
        },
      ),
    _ => null,
  };

  final double? costUsd;

  /// Input tokens outside the prompt cache.
  final int inputTokens;
  final int outputTokens;

  /// Tokens written to and read from the prompt cache.
  final int cacheTokens;

  /// The written part of [cacheTokens]; `null` = unknown.
  final int? cacheWriteTokens;
}

/// Kind of an output block (`JobOutputKind`).
enum JobOutputKind {
  text('text'),
  tool('tool'),
  status('status'),
  error('error');

  const JobOutputKind(this.wire);

  final String wire;

  static JobOutputKind fromWire(String value) =>
      enumFromWire(values, value, 'JobOutputKind', (kind) => kind.wire);
}

/// State of a change set (`ChangeSetStatus`).
enum ChangeSetStatus {
  open('open'),
  approved('approved'),
  merging('merging'),
  merged('merged'),
  partiallyMerged('partially_merged'),
  conflict('conflict'),
  failed('failed'),
  closed('closed');

  const ChangeSetStatus(this.wire);

  final String wire;

  static ChangeSetStatus fromWire(String value) =>
      enumFromWire(values, value, 'ChangeSetStatus', (status) => status.wire);
}

/// A decision about a finished change set that waits for a human (`PendingDecision`).
enum PendingDecision {
  approval('approval'),
  conflict('conflict');

  const PendingDecision(this.wire);

  final String wire;
}

/// State of a pull request per repository (`PullRequestState`).
enum PullRequestState {
  open('open'),
  merged('merged'),
  closed('closed'),
  conflict('conflict'),
  unknown('unknown');

  const PullRequestState(this.wire);

  final String wire;

  static PullRequestState fromWire(String value) =>
      enumFromWire(values, value, 'PullRequestState', (state) => state.wire);
}

/// A job (`Job`): a task for an agent, executed on a runner.
class Job {
  const Job({
    required this.id,
    required this.projectId,
    required this.number,
    required this.agentId,
    required this.agentHandle,
    required this.agentName,
    required this.teamId,
    required this.teamName,
    required this.instruction,
    required this.repositoryAliases,
    required this.createdById,
    required this.createdByName,
    required this.priority,
    required this.status,
    required this.runnerId,
    required this.hostName,
    required this.runnerOwnerName,
    required this.queueReason,
    required this.error,
    required this.threadRootMessageId,
    required this.branch,
    required this.retryOfJobId,
    required this.requestedByJobId,
    required this.coordinator,
    required this.createdAt,
    required this.startedAt,
    required this.finishedAt,
    required this.model,
    this.effort,
    this.usage,
    required this.attempt,
    required this.activity,
    required this.latestReply,
    required this.changeSetStatus,
    required this.usageLimitUntil,
    required this.waitingForLogin,
    required this.reviewsJobId,
    required this.closedAt,
    required this.closeReason,
    this.dependsOnJobIds = const <String>[],
    this.flowArchivedAt,
    this.pendingDecision,
    this.chainHeld = false,
    this.verify,
    this.workJobId,
    String? workThreadId,
    this.plan,
  }) : workThreadId = workThreadId ?? threadRootMessageId;

  factory Job.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'projectId': String projectId,
      'number': int number,
      'agentId': String? agentId,
      'agentHandle': String agentHandle,
      'agentName': String agentName,
      'teamId': String? teamId,
      'teamName': String teamName,
      'instruction': String instruction,
      'repositoryAliases': List<Object?> repositoryAliases,
      'createdById': String? createdById,
      'createdByName': String? createdByName,
      'priority': int priority,
      'status': String status,
      'runnerId': String? runnerId,
      'hostName': String? hostName,
      'runnerOwnerName': String? runnerOwnerName,
      'queueReason': String? queueReason,
      'error': String? error,
      'threadRootMessageId': String threadRootMessageId,
      'branch': String branch,
      'retryOfJobId': String? retryOfJobId,
      'requestedByJobId': String? requestedByJobId,
      'coordinator': bool coordinator,
      'createdAt': String createdAt,
      'startedAt': String? startedAt,
      'finishedAt': String? finishedAt,
      'model': String? model,
      'attempt': int attempt,
      'activity': String? activity,
      'latestReply': Object? latestReply,
      'changeSetStatus': String? changeSetStatus,
      'usageLimitUntil': String? usageLimitUntil,
      'waitingForLogin': Object? waitingForLogin,
      'reviewsJobId': String? reviewsJobId,
      'closedAt': String? closedAt,
      'closeReason': String? closeReason,
    }
        when attempt >= 1 &&
            (reviewsJobId == null || isUuid(reviewsJobId)) &&
            (usageLimitUntil == null || isIsoTimestamp(usageLimitUntil)) &&
            (closedAt == null || isIsoTimestamp(closedAt)) &&
            isUuid(id) &&
            isUuid(projectId) &&
            (agentId == null || isUuid(agentId)) &&
            (teamId == null || isUuid(teamId)) &&
            (createdById == null || isUuid(createdById)) &&
            (runnerId == null || isUuid(runnerId)) &&
            isUuid(threadRootMessageId) &&
            (retryOfJobId == null || isUuid(retryOfJobId)) &&
            (requestedByJobId == null || isUuid(requestedByJobId)) &&
            isIsoTimestamp(createdAt) &&
            (startedAt == null || isIsoTimestamp(startedAt)) &&
            (finishedAt == null || isIsoTimestamp(finishedAt)) =>
      Job(
        id: id,
        projectId: projectId,
        number: number,
        agentId: agentId,
        agentHandle: agentHandle,
        agentName: agentName,
        teamId: teamId,
        teamName: teamName,
        instruction: instruction,
        repositoryAliases: repositoryAliases.map(_stringOf).toList(),
        createdById: createdById,
        createdByName: createdByName,
        priority: priority,
        status: JobStatus.fromWire(status),
        runnerId: runnerId,
        hostName: hostName,
        runnerOwnerName: runnerOwnerName,
        queueReason: queueReason,
        error: error,
        threadRootMessageId: threadRootMessageId,
        branch: branch,
        retryOfJobId: retryOfJobId,
        requestedByJobId: requestedByJobId,
        coordinator: coordinator,
        createdAt: parseIsoTimestamp(createdAt),
        startedAt: startedAt == null ? null : parseIsoTimestamp(startedAt),
        finishedAt: finishedAt == null ? null : parseIsoTimestamp(finishedAt),
        model: model,
        effort: switch (json['effort']) {
          String effort => effort,
          _ => null,
        },
        usage: JobUsage.tryFromJson(json['usage']),
        attempt: attempt,
        activity: activity,
        latestReply: latestReply == null
            ? null
            : JobReply.fromJson(latestReply),
        changeSetStatus: changeSetStatus == null
            ? null
            : ChangeSetStatus.fromWire(changeSetStatus),
        usageLimitUntil: usageLimitUntil == null
            ? null
            : parseIsoTimestamp(usageLimitUntil),
        waitingForLogin: waitingForLogin == null
            ? null
            : WaitingForLogin.fromJson(waitingForLogin),
        reviewsJobId: reviewsJobId,
        closedAt: closedAt == null ? null : parseIsoTimestamp(closedAt),
        closeReason: closeReason,
        dependsOnJobIds: _dependsOnOf(json),
        flowArchivedAt: _flowArchivedAtOf(json),
        pendingDecision: _pendingDecisionOf(json),
        chainHeld: json['chainHeld'] == true,
        verify: JobVerify.tryFromJson(json['verify']),
        workJobId: _optionalUuidOf(json, 'workJobId'),
        workThreadId: _optionalUuidOf(json, 'workThreadId'),
        plan: JobPlanRef.tryFromJson(json['plan']),
      ),
    _ => throw ApiFormatException.shape('Job'),
  };

  /// The same job with [reply] as the agent's newest reply.
  Job withLatestReply(JobReply reply) => Job(
    id: id,
    projectId: projectId,
    number: number,
    agentId: agentId,
    agentHandle: agentHandle,
    agentName: agentName,
    teamId: teamId,
    teamName: teamName,
    instruction: instruction,
    repositoryAliases: repositoryAliases,
    createdById: createdById,
    createdByName: createdByName,
    priority: priority,
    status: status,
    runnerId: runnerId,
    hostName: hostName,
    runnerOwnerName: runnerOwnerName,
    queueReason: queueReason,
    error: error,
    threadRootMessageId: threadRootMessageId,
    branch: branch,
    retryOfJobId: retryOfJobId,
    requestedByJobId: requestedByJobId,
    coordinator: coordinator,
    createdAt: createdAt,
    startedAt: startedAt,
    finishedAt: finishedAt,
    model: model,
    effort: effort,
    usage: usage,
    attempt: attempt,
    activity: activity,
    latestReply: reply,
    changeSetStatus: changeSetStatus,
    usageLimitUntil: usageLimitUntil,
    waitingForLogin: waitingForLogin,
    reviewsJobId: reviewsJobId,
    closedAt: closedAt,
    closeReason: closeReason,
    dependsOnJobIds: dependsOnJobIds,
    flowArchivedAt: flowArchivedAt,
    pendingDecision: pendingDecision,
    chainHeld: chainHeld,
    verify: verify,
    workJobId: workJobId,
    workThreadId: workThreadId,
    plan: plan,
  );

  /// Optional uuid fields, so that older servers still work.
  static String? _optionalUuidOf(Object? json, String key) =>
      switch (json is Map ? json[key] : null) {
        null => null,
        String value when isUuid(value) => value,
        _ => throw ApiFormatException.shape('Job.$key'),
      };

  /// `dependsOnJobIds` is optional so that older servers still work.
  static List<String> _dependsOnOf(Object? json) =>
      switch (json is Map ? json['dependsOnJobIds'] : null) {
        null => const <String>[],
        List<Object?> ids =>
          ids
              .map(
                (id) => switch (id) {
                  String text when isUuid(text) => text,
                  _ => throw ApiFormatException.shape('Job.dependsOnJobIds'),
                },
              )
              .toList(),
        _ => throw ApiFormatException.shape('Job.dependsOnJobIds'),
      };

  /// `pendingDecision` is optional so that older servers still work; unknown values count as nothing pending.
  static PendingDecision? _pendingDecisionOf(Object? json) =>
      switch (json is Map ? json['pendingDecision'] : null) {
        String value =>
          PendingDecision.values
              .where((decision) => decision.wire == value)
              .firstOrNull,
        _ => null,
      };

  static DateTime? _flowArchivedAtOf(Object? json) =>
      switch (json is Map ? json['flowArchivedAt'] : null) {
        null => null,
        String value when isIsoTimestamp(value) => parseIsoTimestamp(value),
        _ => throw ApiFormatException.shape('Job.flowArchivedAt'),
      };

  final String id;
  final String projectId;

  /// Sequential number per project (`#142`).
  final int number;
  final String? agentId;
  final String agentHandle;
  final String agentName;
  final String? teamId;
  final String teamName;
  final String instruction;
  final List<String> repositoryAliases;
  final String? createdById;
  final String? createdByName;
  final int priority;
  final JobStatus status;
  final String? runnerId;
  final String? hostName;
  final String? runnerOwnerName;
  final String? queueReason;
  final String? error;
  final String threadRootMessageId;
  final String branch;
  final String? retryOfJobId;
  final String? requestedByJobId;
  final bool coordinator;
  final DateTime createdAt;
  final DateTime? startedAt;
  final DateTime? finishedAt;

  /// Model the job runs with; `null` = the CLI's default.
  final String? model;

  /// Reasoning effort the job runs with; `null` = the CLI's default.
  final String? effort;

  /// Costs and tokens; `null` as long as the CLI has reported nothing.
  final JobUsage? usage;

  /// Attempt (from 1): a retry keeps the number, only `attempt` counts up.
  final int attempt;

  /// What the job is working on right now ("Reading README.md"); `null` before the first output.
  final String? activity;

  /// Newest agent message in the thread (without plan messages).
  final JobReply? latestReply;

  /// State of the change set, e.g. conflict; `null` without a change set.
  final ChangeSetStatus? changeSetStatus;

  /// Waiting for usage until this point in time.
  final DateTime? usageLimitUntil;

  /// Waiting because the CLI is signed out on this host.
  final WaitingForLogin? waitingForLogin;

  /// Coordinator run that judges this job's change set.
  final String? reviewsJobId;

  /// Closed by the coordinator (done, replaced, or no longer needed).
  final DateTime? closedAt;
  final String? closeReason;

  /// Direct predecessors: the job only starts once these have succeeded.
  final List<String> dependsOnJobIds;

  /// Flow archived in the web app's "Jobs" tab (display only).
  final DateTime? flowArchivedAt;

  /// A decision only a human can make about the change set: approve it, or resolve a conflict nobody handles.
  final PendingDecision? pendingDecision;

  /// Loop protection: the job waits because its automatic chain has reached a limit ([queueReason] names it).
  final bool chainHeld;

  /// Result of the verify loop (tests, lint, build before the pull request); `null` if it did not run.
  final JobVerify? verify;

  /// The job whose thread holds this job's root: this job is a step (sub-task) of that work. `null` for a job
  /// started from the main chat.
  final String? workJobId;

  /// Thread that shows this job: the work's thread for a sub-task, otherwise the job's own thread.
  final String workThreadId;

  /// The plan of a coordinator run, if it proposed one.
  final JobPlanRef? plan;

  /// A step of another job's work.
  bool get isSubTask => workJobId != null;
}

/// The plan a coordinator run proposed (`Job.plan`).
class JobPlanRef {
  const JobPlanRef({required this.id, required this.status});

  final String id;
  final PlanStatus status;

  /// Lenient: older servers omit the field; unknown states count as no plan.
  static JobPlanRef? tryFromJson(Object? json) => switch (json) {
    {'id': String id, 'status': String status} when isUuid(id) =>
      switch (PlanStatus.values.where((s) => s.wire == status).firstOrNull) {
        final PlanStatus value => JobPlanRef(id: id, status: value),
        null => null,
      },
    _ => null,
  };
}

/// Result of the verify loop of a job (`JobVerify`).
class JobVerify {
  const JobVerify({
    required this.ok,
    required this.repairRounds,
    required this.command,
  });

  /// Lenient: older servers omit the field and an unknown shape counts as "no result".
  static JobVerify? tryFromJson(Object? json) => switch (json) {
    {'ok': bool ok, 'repairRounds': int repairRounds} when repairRounds >= 0 =>
      JobVerify(
        ok: ok,
        repairRounds: repairRounds,
        command: switch (json['command']) {
          String command => command,
          _ => null,
        },
      ),
    _ => null,
  };

  final bool ok;
  final int repairRounds;
  final String? command;
}

/// A repository of the change set of a job (`JobRepository`).
class JobRepository {
  const JobRepository({
    required this.alias,
    required this.branch,
    required this.pushed,
    required this.commitCount,
    required this.pullRequestUrl,
    required this.compareUrl,
    required this.error,
    required this.prNumber,
    required this.prState,
    required this.mergeable,
    required this.mergeCommitSha,
    required this.mergeError,
    required this.mergeOrder,
  });

  factory JobRepository.fromJson(Object? json) => switch (json) {
    {
      'alias': String alias,
      'branch': String branch,
      'pushed': bool pushed,
      'commitCount': int commitCount,
      'pullRequestUrl': String? pullRequestUrl,
      'compareUrl': String? compareUrl,
      'error': String? error,
      'prNumber': int? prNumber,
      'prState': String? prState,
      'mergeable': bool? mergeable,
      'mergeCommitSha': String? mergeCommitSha,
      'mergeError': String? mergeError,
      'mergeOrder': int? mergeOrder,
    }
        when commitCount >= 0 &&
            (prNumber == null || prNumber >= 1) &&
            (mergeOrder == null || mergeOrder >= 0) =>
      JobRepository(
        alias: alias,
        branch: branch,
        pushed: pushed,
        commitCount: commitCount,
        pullRequestUrl: pullRequestUrl,
        compareUrl: compareUrl,
        error: error,
        prNumber: prNumber,
        prState: prState == null ? null : PullRequestState.fromWire(prState),
        mergeable: mergeable,
        mergeCommitSha: mergeCommitSha,
        mergeError: mergeError,
        mergeOrder: mergeOrder,
      ),
    _ => throw ApiFormatException.shape('JobRepository'),
  };

  final String alias;
  final String branch;
  final bool pushed;
  final int commitCount;
  final String? pullRequestUrl;
  final String? compareUrl;
  final String? error;
  final int? prNumber;
  final PullRequestState? prState;
  final bool? mergeable;
  final String? mergeCommitSha;
  final String? mergeError;
  final int? mergeOrder;
}

/// Change set of a job (`ChangeSet`). `canApprove` applies to the requesting user.
class ChangeSet {
  const ChangeSet({
    required this.id,
    required this.jobId,
    required this.status,
    required this.mergeMethod,
    required this.approvedById,
    required this.approvedByName,
    required this.approvedAt,
    required this.mergedAt,
    required this.error,
    required this.mergeableByOrca,
    required this.canApprove,
    required this.canResolveConflicts,
  });

  factory ChangeSet.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'jobId': String jobId,
      'status': String status,
      'mergeMethod': String mergeMethod,
      'approvedById': String? approvedById,
      'approvedByName': String? approvedByName,
      'approvedAt': String? approvedAt,
      'mergedAt': String? mergedAt,
      'error': String? error,
      'mergeableByOrca': bool mergeableByOrca,
      'canApprove': bool canApprove,
      'canResolveConflicts': bool canResolveConflicts,
    }
        when isUuid(id) &&
            isUuid(jobId) &&
            (approvedById == null || isUuid(approvedById)) &&
            (approvedAt == null || isIsoTimestamp(approvedAt)) &&
            (mergedAt == null || isIsoTimestamp(mergedAt)) =>
      ChangeSet(
        id: id,
        jobId: jobId,
        status: ChangeSetStatus.fromWire(status),
        mergeMethod: mergeMethod,
        approvedById: approvedById,
        approvedByName: approvedByName,
        approvedAt: approvedAt == null ? null : parseIsoTimestamp(approvedAt),
        mergedAt: mergedAt == null ? null : parseIsoTimestamp(mergedAt),
        error: error,
        mergeableByOrca: mergeableByOrca,
        canApprove: canApprove,
        canResolveConflicts: canResolveConflicts,
      ),
    _ => throw ApiFormatException.shape('ChangeSet'),
  };

  final String id;
  final String jobId;
  final ChangeSetStatus status;
  final String mergeMethod;
  final String? approvedById;
  final String? approvedByName;
  final DateTime? approvedAt;
  final DateTime? mergedAt;
  final String? error;
  final bool mergeableByOrca;
  final bool canApprove;
  final bool canResolveConflicts;
}

/// Detail view of a job (`JobDetail`): job plus repositories, change set and length of the summary.
class JobDetail {
  const JobDetail({
    required this.job,
    required this.repositories,
    required this.changeSet,
    required this.summaryLength,
  });

  factory JobDetail.fromJson(Object? json) => switch (json) {
    {
      'repositories': List<Object?> repositories,
      'changeSet': Object? changeSet,
      'summaryLength': int? summaryLength,
    }
        when summaryLength == null || summaryLength >= 0 =>
      JobDetail(
        job: Job.fromJson(json),
        repositories: repositories.map(JobRepository.fromJson).toList(),
        changeSet: changeSet == null ? null : ChangeSet.fromJson(changeSet),
        summaryLength: summaryLength,
      ),
    _ => throw ApiFormatException.shape('JobDetail'),
  };

  final Job job;
  final List<JobRepository> repositories;
  final ChangeSet? changeSet;
  final int? summaryLength;
}

/// Response of `GET .../jobs`.
class JobListResponse {
  const JobListResponse({required this.jobs});

  factory JobListResponse.fromJson(Object? json) => switch (json) {
    {'jobs': List<Object?> jobs} => JobListResponse(
      jobs: jobs.map(Job.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('JobListResponse'),
  };

  final List<Job> jobs;
}

/// An output block of a job (`JobOutputChunk`).
class JobOutputChunk {
  const JobOutputChunk({required this.kind, required this.text});

  factory JobOutputChunk.fromJson(Object? json) => switch (json) {
    {'kind': String kind, 'text': String text} => JobOutputChunk(
      kind: JobOutputKind.fromWire(kind),
      text: text,
    ),
    _ => throw ApiFormatException.shape('JobOutputChunk'),
  };

  final JobOutputKind kind;
  final String text;
}

/// Stored output block with sequence number (`JobOutputEntry`).
class JobOutputEntry {
  const JobOutputEntry({
    required this.seq,
    required this.chunks,
    required this.createdAt,
  });

  factory JobOutputEntry.fromJson(Object? json) => switch (json) {
    {
      'seq': int seq,
      'chunks': List<Object?> chunks,
      'createdAt': String createdAt,
    }
        when seq >= 1 && isIsoTimestamp(createdAt) =>
      JobOutputEntry(
        seq: seq,
        chunks: chunks.map(JobOutputChunk.fromJson).toList(),
        createdAt: parseIsoTimestamp(createdAt),
      ),
    _ => throw ApiFormatException.shape('JobOutputEntry'),
  };

  final int seq;
  final List<JobOutputChunk> chunks;
  final DateTime createdAt;
}

/// A page of the output (`JobOutputPage`); `nextAfterSeq` is `null` at the end.
class JobOutputPage {
  const JobOutputPage({required this.entries, required this.nextAfterSeq});

  factory JobOutputPage.fromJson(Object? json) => switch (json) {
    {'entries': List<Object?> entries, 'nextAfterSeq': int? nextAfterSeq}
        when nextAfterSeq == null || nextAfterSeq >= 1 =>
      JobOutputPage(
        entries: entries.map(JobOutputEntry.fromJson).toList(),
        nextAfterSeq: nextAfterSeq,
      ),
    _ => throw ApiFormatException.shape('JobOutputPage'),
  };

  final List<JobOutputEntry> entries;
  final int? nextAfterSeq;
}

String _stringOf(Object? value) => switch (value) {
  String text => text,
  _ => throw ApiFormatException.shape('Job.repositoryAliases'),
};

/// The agent's newest reply in a job's thread (`JobReply`).
class JobReply {
  const JobReply({
    required this.messageId,
    required this.body,
    required this.createdAt,
  });

  factory JobReply.fromJson(Object? json) => switch (json) {
    {
      'messageId': String messageId,
      'body': String body,
      'createdAt': String createdAt,
    }
        when isUuid(messageId) && isIsoTimestamp(createdAt) =>
      JobReply(
        messageId: messageId,
        body: body,
        createdAt: parseIsoTimestamp(createdAt),
      ),
    _ => throw ApiFormatException.shape('JobReply'),
  };

  final String messageId;
  final String body;
  final DateTime createdAt;
}

/// The job is waiting for a new sign-in of the CLI on a host.
/// Provider of a sign-in on a host (`LoginProvider`).
enum LoginProvider {
  claude('claude', 'Claude'),
  codex('codex', 'Codex'),
  github('github', 'GitHub');

  const LoginProvider(this.wire, this.label);

  final String wire;

  /// Anzeigename wie `LOGIN_PROVIDER_LABELS`.
  final String label;
}

class WaitingForLogin {
  const WaitingForLogin({
    required this.hostId,
    required this.hostName,
    required this.provider,
  });

  factory WaitingForLogin.fromJson(Object? json) => switch (json) {
    {
      'hostId': String hostId,
      'hostName': String hostName,
      'provider': String provider,
    }
        when isUuid(hostId) =>
      WaitingForLogin(
        hostId: hostId,
        hostName: hostName,
        provider: enumFromWire(
          LoginProvider.values,
          provider,
          'LoginProvider',
          (value) => value.wire,
        ),
      ),
    _ => throw ApiFormatException.shape('WaitingForLogin'),
  };

  final String hostId;
  final String hostName;
  final LoginProvider provider;
}
