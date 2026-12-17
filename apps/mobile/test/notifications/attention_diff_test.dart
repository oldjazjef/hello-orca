import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/notifications/attention_diff.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';

const String _project = '11111111-1111-4111-8111-111111111111';
const String _chat = '22222222-2222-4222-8222-222222222222';

ChatActivity _activity({
  Set<AttentionReason> reasons = const {},
  bool working = false,
  String? chatId,
}) => ChatActivity(
  projectId: _project,
  chatId: chatId,
  reasons: reasons,
  working: working,
);

const NotificationSettings _all = NotificationSettings(
  enabled: true,
  events: {...NotificationSettings.defaultEvents, NotifyEvent.done},
);

void main() {
  test('a new reason is announced once', () {
    final before = snapshotOf([_activity(working: true)]);
    final now = [
      _activity(reasons: {AttentionReason.question}, working: true),
    ];
    expect(
      diffActivity(
        before: before,
        now: now,
        settings: _all,
      ).map((n) => n.event),
      [NotifyEvent.question],
    );
    expect(
      diffActivity(before: snapshotOf(now), now: now, settings: _all),
      isEmpty,
    );
  });

  test('a chat that stops working is done, unless it waits on a human', () {
    final before = snapshotOf([_activity(working: true, chatId: _chat)]);
    expect(diffActivity(before: before, now: const [], settings: _all), [
      (projectId: _project, chatId: _chat, event: NotifyEvent.done),
    ]);
    expect(
      diffActivity(
        before: before,
        now: [
          _activity(reasons: {AttentionReason.plan}, chatId: _chat),
        ],
        settings: _all,
      ).map((n) => n.event),
      [NotifyEvent.plan],
    );
  });

  test(
    'events that are off, muted projects and disabled settings are silent',
    () {
      final before = snapshotOf([_activity(working: true)]);
      final now = [
        _activity(reasons: {AttentionReason.approval}),
      ];
      final withoutDone = _all.copyWith(
        events: NotificationSettings.defaultEvents,
      );
      expect(
        diffActivity(before: before, now: const [], settings: withoutDone),
        isEmpty,
      );
      expect(
        diffActivity(
          before: before,
          now: now,
          settings: _all.copyWith(mutedProjectIds: {_project}),
        ),
        isEmpty,
      );
      expect(
        diffActivity(
          before: before,
          now: now,
          settings: _all.copyWith(enabled: false),
        ),
        isEmpty,
      );
    },
  );

  test('unknown reasons of a newer server are ignored', () {
    final parsed = ChatActivity.fromJson({
      'projectId': _project,
      'chatId': null,
      'reasons': ['question', 'something-new'],
      'working': false,
    });
    expect(parsed.reasons, {AttentionReason.question});
  });
}
