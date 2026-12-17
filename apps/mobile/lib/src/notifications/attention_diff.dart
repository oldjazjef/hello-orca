import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';

/// Something new that is worth a notification.
typedef AttentionNotice = ({
  String projectId,
  String? chatId,
  NotifyEvent event,
});

/// What a chat looked like at the last check: the reasons it waited on a human, and whether it worked.
typedef ChatSnapshot = ({Set<AttentionReason> reasons, bool working});

String chatKey(String projectId, String? chatId) =>
    '$projectId#${chatId ?? ''}';

Map<String, ChatSnapshot> snapshotOf(List<ChatActivity> activity) => {
  for (final entry in activity)
    chatKey(entry.projectId, entry.chatId): (
      reasons: entry.reasons,
      working: entry.working,
    ),
};

/// What is new in [now] compared with [before], for the events and projects [settings] allows.
///
/// A reason counts when it was not there before. «Done» counts when a chat that was working is neither working nor
/// waiting on a human any more (if it waits, that is the notice). A job that starts and ends between two checks is
/// not seen: Android gives background work no finer schedule than about 15 minutes.
List<AttentionNotice> diffActivity({
  required Map<String, ChatSnapshot> before,
  required List<ChatActivity> now,
  required NotificationSettings settings,
}) {
  final notices = <AttentionNotice>[];
  final seen = <String>{};
  for (final entry in now) {
    final key = chatKey(entry.projectId, entry.chatId);
    seen.add(key);
    final previous = before[key];
    for (final reason in AttentionReason.values) {
      if (entry.reasons.contains(reason) &&
          !(previous?.reasons.contains(reason) ?? false)) {
        _add(
          notices,
          entry.projectId,
          entry.chatId,
          NotifyEvent.ofReason(reason),
          settings,
        );
      }
    }
    if (previous != null &&
        previous.working &&
        !entry.working &&
        entry.reasons.isEmpty) {
      _add(notices, entry.projectId, entry.chatId, NotifyEvent.done, settings);
    }
  }
  // Chats with nothing going on are missing from the response: they have finished.
  for (final MapEntry(:key, :value) in before.entries) {
    if (!seen.contains(key) && value.working) {
      final parts = key.split('#');
      final chatId = parts[1].isEmpty ? null : parts[1];
      _add(notices, parts[0], chatId, NotifyEvent.done, settings);
    }
  }
  return notices;
}

void _add(
  List<AttentionNotice> notices,
  String projectId,
  String? chatId,
  NotifyEvent event,
  NotificationSettings settings,
) {
  if (settings.wants(event, projectId)) {
    notices.add((projectId: projectId, chatId: chatId, event: event));
  }
}
