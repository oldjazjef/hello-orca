import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Why a chat waits for a human (`AttentionReason` of the server).
enum AttentionReason {
  question('question'),
  login('login'),
  plan('plan'),
  approval('approval'),
  conflict('conflict');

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
List<ChatActivity> parseChatActivity(Object? json) => switch (json) {
  {'activity': List<Object?> entries} =>
    entries.map(ChatActivity.fromJson).toList(),
  _ => throw ApiFormatException.shape('ChatActivityResponse'),
};
