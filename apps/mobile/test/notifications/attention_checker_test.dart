import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/notifications/attention_checker.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';
import 'package:orca_mobile/src/notifications/notification_target.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';

import '../support/memory_key_value_store.dart';

const String _workspace = '33333333-3333-4333-8333-333333333333';
const String _project = '11111111-1111-4111-8111-111111111111';

class _Sink implements NoticeSink {
  final List<NoticeToShow> shown = [];

  @override
  Future<void> show(List<NoticeToShow> notices) async => shown.addAll(notices);
}

void main() {
  late MemoryKeyValueStore store;
  late _Sink sink;
  late List<Object?> activity;
  late AttentionChecker checker;

  setUp(() async {
    store = MemoryKeyValueStore();
    sink = _Sink();
    activity = [];
    await InstanceRepository(store).save(
      InstanceCatalog(
        instances: [
          SavedInstance(
            id: 'one',
            baseUrl: Uri.parse('http://orca.test'),
            sessionCookie: 'cookie',
          ),
        ],
        activeId: 'one',
      ),
    );
    await NotificationSettingsRepository(store).save(
      const NotificationSettings(
        enabled: true,
        events: {...NotificationSettings.defaultEvents, NotifyEvent.done},
      ),
    );
    final client = MockClient((request) async {
      Object? body;
      switch (request.url.path) {
        case '/api/workspaces':
          body = {
            'workspaces': [
              {'id': _workspace, 'name': 'Home', 'role': 'owner'},
            ],
          };
        case '/api/workspaces/$_workspace/chat-activity':
          body = {'activity': activity};
        case '/api/workspaces/$_workspace/projects':
          body = {
            'projects': [
              {
                'id': _project,
                'workspaceId': _workspace,
                'name': 'Mind World',
                'description': '',
                'createdAt': '2026-12-01T10:00:00.000Z',
                'archivedAt': null,
              },
            ],
          };
        default:
          return http.Response('{}', 404);
      }
      return http.Response(
        jsonEncode(body),
        200,
        headers: {'content-type': 'application/json'},
      );
    });
    checker = AttentionChecker(store: store, httpClient: client, sink: sink);
  });

  Map<String, Object?> entry({
    List<String> reasons = const [],
    bool working = false,
  }) => {
    'projectId': _project,
    'chatId': null,
    'reasons': reasons,
    'working': working,
  };

  test(
    'the first check only remembers; later new things are announced',
    () async {
      activity = [
        entry(reasons: ['question'], working: true),
      ];
      await checker.check();
      expect(sink.shown, isEmpty);

      activity = [
        entry(reasons: ['question', 'plan'], working: true),
      ];
      await checker.check();
      expect(sink.shown, hasLength(1));
      expect(sink.shown.single.event, NotifyEvent.plan);
      expect(sink.shown.single.projectName, 'Mind World');
      expect(sink.shown.single.target.instanceId, 'one');
      expect(sink.shown.single.target.workspaceId, _workspace);

      sink.shown.clear();
      activity = [];
      await checker.check();
      expect(sink.shown.map((n) => n.event), [NotifyEvent.done]);
    },
  );

  test('notify false only remembers', () async {
    activity = [];
    await checker.check();
    activity = [
      entry(reasons: ['question']),
    ];
    await checker.check(notify: false);
    await checker.check();
    expect(sink.shown, isEmpty);
  });

  test('nothing happens while notifications are off', () async {
    await NotificationSettingsRepository(store)
        .save(const NotificationSettings());
    activity = [
      entry(reasons: ['question']),
    ];
    await checker.check();
    expect(store.values.containsKey(AttentionChecker.snapshotKey), isFalse);
  });

  test('target round trip and foreign payloads', () {
    const target = NotificationTarget(
      instanceId: 'one',
      workspaceId: _workspace,
      projectId: _project,
    );
    final parsed = NotificationTarget.tryParse(target.toPayload());
    expect(parsed?.projectId, _project);
    expect(parsed?.chatId, isNull);
    expect(NotificationTarget.tryParse('nope'), isNull);
    expect(NotificationTarget.tryParse(null), isNull);
  });
}
