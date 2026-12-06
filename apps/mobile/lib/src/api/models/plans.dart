import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Zustand eines Koordinator-Plans (`PlanStatus`).
enum PlanStatus {
  proposed('proposed'),
  approved('approved'),
  rejected('rejected'),
  executing('executing'),
  done('done'),
  failed('failed');

  const PlanStatus(this.wire);

  final String wire;

  static PlanStatus fromWire(String value) =>
      enumFromWire(values, value, 'PlanStatus', (status) => status.wire);
}

/// Eine Teilaufgabe mit dem Stand ihres Jobs (`PlanTaskView`).
class PlanTaskView {
  const PlanTaskView({
    required this.key,
    required this.target,
    required this.targetName,
    required this.instruction,
    required this.repositories,
    required this.dependsOn,
    required this.jobId,
    required this.jobNumber,
    required this.jobStatus,
    required this.queueReason,
  });

  factory PlanTaskView.fromJson(Object? json) => switch (json) {
    {
      'key': String key,
      'target': String target,
      'targetName': String targetName,
      'instruction': String instruction,
      'repositories': List<Object?> repositories,
      'dependsOn': List<Object?> dependsOn,
      'jobId': String? jobId,
      'jobNumber': int? jobNumber,
      'jobStatus': String? jobStatus,
      'queueReason': String? queueReason,
    }
        when (jobId == null || isUuid(jobId)) &&
            (jobNumber == null || jobNumber >= 1) =>
      PlanTaskView(
        key: key,
        target: target,
        targetName: targetName,
        instruction: instruction,
        repositories: repositories.map(_stringOf).toList(),
        dependsOn: dependsOn.map(_stringOf).toList(),
        jobId: jobId,
        jobNumber: jobNumber,
        jobStatus: jobStatus == null ? null : JobStatus.fromWire(jobStatus),
        queueReason: queueReason,
      ),
    _ => throw ApiFormatException.shape('PlanTaskView'),
  };

  final String key;
  final String target;
  final String targetName;
  final String instruction;
  final List<String> repositories;
  final List<String> dependsOn;
  final String? jobId;
  final int? jobNumber;

  /// Stand des Jobs; `null`, solange der Plan nicht läuft.
  final JobStatus? jobStatus;
  final String? queueReason;
}

/// Ein Plan mit allen Teilaufgaben (`Plan`). `canEdit` und `canApprove` sagen, was der Benutzer darf.
class Plan {
  const Plan({
    required this.id,
    required this.projectId,
    required this.coordinatorJobId,
    required this.coordinatorJobNumber,
    required this.messageId,
    required this.status,
    required this.summary,
    required this.requestedByName,
    required this.approvedByName,
    required this.approvedAt,
    required this.createdAt,
    required this.tasks,
    required this.canEdit,
    required this.canApprove,
  });

  factory Plan.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'projectId': String projectId,
      'coordinatorJobId': String coordinatorJobId,
      'coordinatorJobNumber': int coordinatorJobNumber,
      'messageId': String? messageId,
      'status': String status,
      'summary': String summary,
      'requestedByName': String? requestedByName,
      'approvedByName': String? approvedByName,
      'approvedAt': String? approvedAt,
      'createdAt': String createdAt,
      'tasks': List<Object?> tasks,
      'canEdit': bool canEdit,
      'canApprove': bool canApprove,
    }
        when isUuid(id) &&
            isUuid(projectId) &&
            isUuid(coordinatorJobId) &&
            coordinatorJobNumber >= 1 &&
            (messageId == null || isUuid(messageId)) &&
            isIsoTimestamp(createdAt) &&
            (approvedAt == null || isIsoTimestamp(approvedAt)) =>
      Plan(
        id: id,
        projectId: projectId,
        coordinatorJobId: coordinatorJobId,
        coordinatorJobNumber: coordinatorJobNumber,
        messageId: messageId,
        status: PlanStatus.fromWire(status),
        summary: summary,
        requestedByName: requestedByName,
        approvedByName: approvedByName,
        approvedAt: approvedAt == null ? null : parseIsoTimestamp(approvedAt),
        createdAt: parseIsoTimestamp(createdAt),
        tasks: tasks.map(PlanTaskView.fromJson).toList(),
        canEdit: canEdit,
        canApprove: canApprove,
      ),
    _ => throw ApiFormatException.shape('Plan'),
  };

  final String id;
  final String projectId;
  final String coordinatorJobId;
  final int coordinatorJobNumber;
  final String? messageId;
  final PlanStatus status;
  final String summary;
  final String? requestedByName;
  final String? approvedByName;
  final DateTime? approvedAt;
  final DateTime createdAt;
  final List<PlanTaskView> tasks;
  final bool canEdit;
  final bool canApprove;
}

String _stringOf(Object? value) => switch (value) {
  String text => text,
  _ => throw ApiFormatException.shape('Plan.string'),
};
