import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// A separate chat besides the main chat (`ProjectChat`), created or forked in the web app.
class ProjectChat {
  const ProjectChat({
    required this.id,
    required this.projectId,
    required this.title,
    required this.forked,
    required this.archived,
    required this.createdAt,
    required this.lastMessageAt,
  });

  factory ProjectChat.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'projectId': String projectId,
      'title': String title,
      'forkedFrom': Object? forkedFrom,
      'archived': bool archived,
      'createdAt': String createdAt,
      'lastMessageAt': String lastMessageAt,
    }
        when isUuid(id) &&
            isUuid(projectId) &&
            isIsoTimestamp(createdAt) &&
            isIsoTimestamp(lastMessageAt) =>
      ProjectChat(
        id: id,
        projectId: projectId,
        title: title,
        forked: forkedFrom != null,
        archived: archived,
        createdAt: parseIsoTimestamp(createdAt),
        lastMessageAt: parseIsoTimestamp(lastMessageAt),
      ),
    _ => throw ApiFormatException.shape('ProjectChat'),
  };

  final String id;
  final String projectId;
  final String title;

  /// Fork of another chat (inherits its history).
  final bool forked;
  final bool archived;
  final DateTime createdAt;
  final DateTime lastMessageAt;
}

/// Response of `GET .../chats` (`ProjectChatListResponse`), most recently active first.
class ProjectChatListResponse {
  const ProjectChatListResponse({required this.chats});

  factory ProjectChatListResponse.fromJson(Object? json) => switch (json) {
    {'chats': List<Object?> chats} => ProjectChatListResponse(
      chats: chats.map(ProjectChat.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('ProjectChatListResponse'),
  };

  final List<ProjectChat> chats;
}
