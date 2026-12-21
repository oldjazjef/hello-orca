import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Message from the server over `/api/projects/stream` (`ProjectServerMessage`, Zod union by `type`).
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
    {
      'type': 'boardChanged',
      'projectId': String projectId,
      'version': int version,
    }
        when isUuid(projectId) && version >= 1 =>
      BoardChangedEvent(
        projectId: projectId,
        version: version,
        boardId: switch (json['boardId']) {
          final String boardId when isUuid(boardId) => boardId,
          _ => null,
        },
      ),
    {'type': 'boardsChanged', 'projectId': String projectId}
        when isUuid(projectId) =>
      BoardsChangedEvent(projectId: projectId),
    {'type': 'chatsChanged', 'projectId': String projectId}
        when isUuid(projectId) =>
      ChatsChangedEvent(projectId: projectId),
    {'type': 'knowledgeChanged', 'projectId': String projectId}
        when isUuid(projectId) =>
      KnowledgeChangedEvent(projectId: projectId),
    {'type': 'knowledgeSourcesChanged', 'projectId': String projectId}
        when isUuid(projectId) =>
      KnowledgeSourcesChangedEvent(
        projectId: projectId,
        sourceId: switch (json['sourceId']) {
          final String sourceId when isUuid(sourceId) => sourceId,
          _ => null,
        },
      ),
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

/// New or changed message in the project (`messageCreated`).
final class MessageCreatedEvent extends ProjectServerMessage {
  const MessageCreatedEvent({required this.projectId, required this.message});

  final String projectId;
  final ChatMessage message;
}

/// An existing message changed, e.g. a question was answered (`messageUpdated`).
final class MessageUpdatedEvent extends ProjectServerMessage {
  const MessageUpdatedEvent({required this.projectId, required this.message});

  final String projectId;
  final ChatMessage message;
}

/// A job changed (`jobUpdated`).
final class JobUpdatedEvent extends ProjectServerMessage {
  const JobUpdatedEvent({required this.projectId, required this.job});

  final String projectId;
  final Job job;
}

/// A runner changed (`runnerUpdated`).
final class RunnerUpdatedEvent extends ProjectServerMessage {
  const RunnerUpdatedEvent({required this.projectId, required this.runner});

  final String projectId;
  final Runner runner;
}

/// New output of a job; only IDs, the client fetches the blocks through the REST API (`jobOutput`).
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

/// A board of a project changed; the client fetches the changes since its version (`boardChanged`).
/// [boardId] is `null` on servers with a single board per project.
final class BoardChangedEvent extends ProjectServerMessage {
  const BoardChangedEvent({
    required this.projectId,
    required this.version,
    this.boardId,
  });

  final String projectId;
  final int version;
  final String? boardId;
}

/// The list of a project's boards changed: new, renamed or deleted (`boardsChanged`).
final class BoardsChangedEvent extends ProjectServerMessage {
  const BoardsChangedEvent({required this.projectId});

  final String projectId;
}

/// Separate chats of a project changed: new, renamed, archived or a new message (`chatsChanged`).
final class ChatsChangedEvent extends ProjectServerMessage {
  const ChatsChangedEvent({required this.projectId});

  final String projectId;
}

/// The knowledge base of a project changed: an entry was created, reviewed or edited (`knowledgeChanged`).
final class KnowledgeChangedEvent extends ProjectServerMessage {
  const KnowledgeChangedEvent({required this.projectId});

  final String projectId;
}

/// A knowledge source (connector) or one of its sync runs changed: status, counters, documents
/// (`knowledgeSourcesChanged`). `sourceId` is `null` when no single source is meant.
final class KnowledgeSourcesChangedEvent extends ProjectServerMessage {
  const KnowledgeSourcesChangedEvent({
    required this.projectId,
    required this.sourceId,
  });

  final String projectId;
  final String? sourceId;
}

/// Confirmation of a subscription (`subscribed`).
final class SubscribedMessage extends ProjectServerMessage {
  const SubscribedMessage({required this.projectIds});

  final List<String> projectIds;
}

/// Error for a client message (`error`), e.g. without access to a project. The connection stays open.
final class StreamErrorMessage extends ProjectServerMessage {
  const StreamErrorMessage({
    required this.code,
    required this.message,
    required this.projectIds,
  });

  /// `forbidden` or `invalid_message`.
  final String code;
  final String message;
  final List<String> projectIds;
}

String _uuidOf(Object? value) => switch (value) {
  String text when isUuid(text) => text,
  _ => throw ApiFormatException.shape('uuid'),
};
