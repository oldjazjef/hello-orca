import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Why a chat waits for a human (`AttentionReason` of the server).
enum AttentionReason {
  question('question'),
  login('login'),
  plan('plan'),
  approval('approval'),
  conflict('conflict'),

  /// Proposed knowledge entries wait for a review. The server reports them separately (`knowledgeReview`); the app
  /// merges them into the activity of the project's main chat.
  knowledge('knowledge');

  const AttentionReason(this.wire);

  final String wire;

  /// `null` for reasons a newer server may add; they are ignored.
  static AttentionReason? fromWire(String value) {
    for (final reason in values) {
      if (reason.wire == value) {
        return reason;
      }
    }
    return null;
  }
}

/// What is going on in one chat (`ChatActivity`): work is happening and/or a human is asked.
class ChatActivity {
  const ChatActivity({
    required this.projectId,
    required this.chatId,
    required this.reasons,
    required this.working,
  });

  factory ChatActivity.fromJson(Object? json) => switch (json) {
    {
      'projectId': String projectId,
      'chatId': String? chatId,
      'reasons': List<Object?> reasons,
      'working': bool working,
    }
        when isUuid(projectId) && (chatId == null || isUuid(chatId)) =>
      ChatActivity(
        projectId: projectId,
        chatId: chatId,
        reasons: {
          for (final reason in reasons)
            if (reason is String) ?AttentionReason.fromWire(reason),
        },
        working: working,
      ),
    _ => throw ApiFormatException.shape('ChatActivity'),
  };

  final String projectId;

  /// `null` = main chat.
  final String? chatId;
  final Set<AttentionReason> reasons;

  /// A job of the chat is open (queued, running, waiting).
  final bool working;
}

/// Parses `GET /workspaces/:id/chat-activity`.
///
/// `knowledgeReview` (proposed knowledge entries per project; absent on older servers) becomes the reason
/// [AttentionReason.knowledge] of the project's main chat.
List<ChatActivity> parseChatActivity(Object? json) => switch (json) {
  {'activity': List<Object?> entries} => _withKnowledgeReview(
    entries.map(ChatActivity.fromJson).toList(),
    switch (json['knowledgeReview']) {
      final List<Object?> counts => counts,
      _ => const <Object?>[],
    },
  ),
  _ => throw ApiFormatException.shape('ChatActivityResponse'),
};

List<ChatActivity> _withKnowledgeReview(
  List<ChatActivity> activity,
  List<Object?> counts,
) {
  final projects = <String>{
    for (final entry in counts)
      if (entry
          case {'projectId': final String projectId, 'count': final int count}
          when isUuid(projectId) && count >= 1)
        projectId,
  };
  if (projects.isEmpty) {
    return activity;
  }
  final result = <ChatActivity>[];
  for (final entry in activity) {
    if (entry.chatId == null && projects.remove(entry.projectId)) {
      result.add(
        ChatActivity(
          projectId: entry.projectId,
          chatId: null,
          reasons: {...entry.reasons, AttentionReason.knowledge},
          working: entry.working,
        ),
      );
    } else {
      result.add(entry);
    }
  }
  for (final projectId in projects) {
    result.add(
      ChatActivity(
        projectId: projectId,
        chatId: null,
        reasons: const {AttentionReason.knowledge},
        working: false,
      ),
    );
  }
  return result;
}

/// What is going on in a project, merged from its chats: why it waits for a human and whether work is happening.
class ProjectActivity {
  const ProjectActivity({required this.reasons, required this.working});

  /// Reasons in the order of [AttentionReason]; empty if nothing waits for a human.
  final List<AttentionReason> reasons;

  /// A job is open in any chat of the project.
  final bool working;

  bool get needsInput => reasons.isNotEmpty;
}

/// Status per project from `chat-activity`; projects where nothing is going on are left out.
Map<String, ProjectActivity> projectActivities(List<ChatActivity> activity) {
  final reasons = <String, Set<AttentionReason>>{};
  final working = <String, bool>{};
  for (final entry in activity) {
    reasons.putIfAbsent(entry.projectId, () => {}).addAll(entry.reasons);
    working[entry.projectId] =
        (working[entry.projectId] ?? false) || entry.working;
  }
  return {
    for (final MapEntry(key: projectId, value: set) in reasons.entries)
      if (set.isNotEmpty || working[projectId]!)
        projectId: ProjectActivity(
          reasons: [
            for (final reason in AttentionReason.values)
              if (set.contains(reason)) reason,
          ],
          working: working[projectId]!,
        ),
  };
}
