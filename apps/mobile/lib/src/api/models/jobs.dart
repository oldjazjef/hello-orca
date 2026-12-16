import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Status eines Jobs (`JobStatus`).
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

  /// Noch nicht abgeschlossen (`ACTIVE_JOB_STATUSES` im Server).
  bool get isActive =>
      this == queued ||
      this == assigned ||
      this == running ||
      this == waitingForInput;
}

/// Art eines Ausgabe-Blocks (`JobOutputKind`).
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

/// Zustand eines Change Sets (`ChangeSetStatus`).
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

/// Stand eines Pull Requests je Repository (`PullRequestState`).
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

/// Ein Job (`Job`): Auftrag an einen Agent, ausgeführt auf einem Runner.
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
    required this.attempt,
    required this.activity,
    required this.latestReply,
    required this.changeSetStatus,
    required this.usageLimitUntil,
    required this.waitingForLogin,
    required this.reviewsJobId,
    required this.closedAt,
    required this.closeReason,
  });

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
      ),
    _ => throw ApiFormatException.shape('Job'),
  };

  /// Derselbe Job mit [reply] als neuester Antwort des Agents.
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
    attempt: attempt,
    activity: activity,
    latestReply: reply,
    changeSetStatus: changeSetStatus,
    usageLimitUntil: usageLimitUntil,
    waitingForLogin: waitingForLogin,
    reviewsJobId: reviewsJobId,
    closedAt: closedAt,
    closeReason: closeReason,
  );

  final String id;
  final String projectId;

  /// Fortlaufende Nummer pro Projekt (`#142`).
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

  /// Modell, mit dem der Job läuft; `null` = Standard der CLI.
  final String? model;

  /// Versuch (ab 1): Ein erneuter Versuch behält die Nummer, nur `attempt` zählt hoch.
  final int attempt;

  /// Woran der Job gerade arbeitet («Liest README.md»); `null` vor der ersten Ausgabe.
  final String? activity;

  /// Neueste Agent-Nachricht im Thread (ohne Plan-Nachrichten).
  final JobReply? latestReply;

  /// Stand des Change Sets, z. B. Konflikt; `null` ohne Change Set.
  final ChangeSetStatus? changeSetStatus;

  /// Wartet auf Nutzungsvolumen bis zu diesem Zeitpunkt.
  final DateTime? usageLimitUntil;

  /// Wartet, weil die CLI auf diesem Host abgemeldet ist.
  final WaitingForLogin? waitingForLogin;

  /// Koordinator-Lauf, der das Change Set dieses Jobs beurteilt.
  final String? reviewsJobId;

  /// Vom Koordinator geschlossen (erledigt, ersetzt oder nicht mehr nötig).
  final DateTime? closedAt;
  final String? closeReason;
}

/// Ein Repository des Change Sets eines Jobs (`JobRepository`).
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

/// Change Set eines Jobs (`ChangeSet`). `canApprove` gilt für den anfragenden Benutzer.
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

/// Detailansicht eines Jobs (`JobDetail`): Job plus Repositories, Change Set und Länge der Zusammenfassung.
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

/// Antwort von `GET .../jobs`.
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

/// Ein Ausgabe-Block eines Jobs (`JobOutputChunk`).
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

/// Gespeicherter Ausgabe-Block mit Sequenznummer (`JobOutputEntry`).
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

/// Eine Seite der Ausgabe (`JobOutputPage`); `nextAfterSeq` ist `null` am Ende.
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

/// Neueste Antwort des Agents im Thread eines Jobs (`JobReply`).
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

/// Der Job wartet auf eine neue Anmeldung der CLI auf einem Host.
/// Anbieter einer Anmeldung auf einem Host (`LoginProvider`).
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
