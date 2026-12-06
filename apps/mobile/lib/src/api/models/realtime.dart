import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Nachricht vom Server über `/api/projects/stream` (`ProjectServerMessage`, Zod-Union nach `type`).
sealed class ProjectServerMessage {
  const ProjectServerMessage();

  factory ProjectServerMessage.fromJson(Object? json) => switch (json) {
    {
      'type': 'messageCreated',
      'projectId': String projectId,
      'message': Object? message,
    }
        when isUuid(projectId) =>
      MessageCreatedEvent(
        projectId: projectId,
        message: ChatMessage.fromJson(message),
      ),
    {
      'type': 'messageUpdated',
      'projectId': String projectId,
      'message': Object? message,
    }
        when isUuid(projectId) =>
      MessageUpdatedEvent(
        projectId: projectId,
        message: ChatMessage.fromJson(message),
      ),
    {'type': 'jobUpdated', 'projectId': String projectId, 'job': Object? job}
        when isUuid(projectId) =>
      JobUpdatedEvent(projectId: projectId, job: Job.fromJson(job)),
    {
      'type': 'runnerUpdated',
      'projectId': String projectId,
      'runner': Object? runner,
    }
        when isUuid(projectId) =>
      RunnerUpdatedEvent(projectId: projectId, runner: Runner.fromJson(runner)),
    {
      'type': 'jobOutput',
      'projectId': String projectId,
      'jobId': String jobId,
      'seq': int seq,
    }
        when isUuid(projectId) && isUuid(jobId) && seq >= 1 =>
      JobOutputEvent(projectId: projectId, jobId: jobId, seq: seq),
    {'type': 'subscribed', 'projectIds': List<Object?> projectIds} =>
      SubscribedMessage(projectIds: projectIds.map(_uuidOf).toList()),
    {
      'type': 'error',
      'code': String code,
      'message': String message,
      'projectIds': List<Object?> projectIds,
    }
        when code == 'forbidden' || code == 'invalid_message' =>
      StreamErrorMessage(
        code: code,
        message: message,
        projectIds: projectIds.map(_uuidOf).toList(),
      ),
    {'type': 'error', 'code': String code, 'message': String message}
        when code == 'forbidden' || code == 'invalid_message' =>
      StreamErrorMessage(code: code, message: message, projectIds: const []),
    _ => throw ApiFormatException.shape('ProjectServerMessage'),
  };
}

/// Neue oder geänderte Nachricht im Projekt (`messageCreated`).
final class MessageCreatedEvent extends ProjectServerMessage {
  const MessageCreatedEvent({required this.projectId, required this.message});

  final String projectId;
  final ChatMessage message;
}

/// Bestehende Nachricht hat sich geändert, z. B. eine Frage wurde beantwortet (`messageUpdated`).
final class MessageUpdatedEvent extends ProjectServerMessage {
  const MessageUpdatedEvent({required this.projectId, required this.message});

  final String projectId;
  final ChatMessage message;
}

/// Job hat sich geändert (`jobUpdated`).
final class JobUpdatedEvent extends ProjectServerMessage {
  const JobUpdatedEvent({required this.projectId, required this.job});

  final String projectId;
  final Job job;
}

/// Runner hat sich geändert (`runnerUpdated`).
final class RunnerUpdatedEvent extends ProjectServerMessage {
  const RunnerUpdatedEvent({required this.projectId, required this.runner});

  final String projectId;
  final Runner runner;
}

/// Neue Ausgabe eines Jobs; nur IDs, die Blöcke holt der Client über die REST-Schnittstelle (`jobOutput`).
final class JobOutputEvent extends ProjectServerMessage {
  const JobOutputEvent({
    required this.projectId,
    required this.jobId,
    required this.seq,
  });

  final String projectId;
  final String jobId;
  final int seq;
}

/// Bestätigung eines Abonnements (`subscribed`).
final class SubscribedMessage extends ProjectServerMessage {
  const SubscribedMessage({required this.projectIds});

  final List<String> projectIds;
}

/// Fehler zu einer Client-Nachricht (`error`), z. B. ohne Zugriff auf ein Projekt. Die Verbindung bleibt offen.
final class StreamErrorMessage extends ProjectServerMessage {
  const StreamErrorMessage({
    required this.code,
    required this.message,
    required this.projectIds,
  });

  /// `forbidden` oder `invalid_message`.
  final String code;
  final String message;
  final List<String> projectIds;
}

String _uuidOf(Object? value) => switch (value) {
  String text when isUuid(text) => text,
  _ => throw ApiFormatException.shape('uuid'),
};
