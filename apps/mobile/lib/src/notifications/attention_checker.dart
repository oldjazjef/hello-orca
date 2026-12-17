import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/notifications/attention_diff.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';
import 'package:orca_mobile/src/notifications/notification_target.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';

/// A notification to show.
typedef NoticeToShow = ({
  NotificationTarget target,
  NotifyEvent event,
  String projectName,
  String? chatTitle,
});

/// Shows notices; the real implementation uses the system notifications.
abstract interface class NoticeSink {
  Future<void> show(List<NoticeToShow> notices);
}

/// One check: asks every signed-in saved server what waits on the person and notifies about what is new.
///
/// Runs in the app (while it lives) and in the background task. Both only read from the server. The first check of a
/// server (or a workspace) only remembers the current state, so turning notifications on does not announce old things.
class AttentionChecker {
  AttentionChecker({
    required this.store,
    required this.httpClient,
    required this.sink,
  });

  static const String snapshotKey = 'orca.notifications.snapshot.v1';

  final KeyValueStore store;
  final http.Client httpClient;
  final NoticeSink sink;

  /// Checks all servers. [notify] false only updates what is remembered (e.g. while the app is in the foreground).
  Future<void> check({bool notify = true}) async {
    final settings = await NotificationSettingsRepository(store).load();
    if (!settings.enabled) {
      return;
    }
    final catalog = await InstanceRepository(store).load();
    final snapshots = await _loadSnapshots();
    final shown = <NoticeToShow>[];
    for (final instance in catalog.instances) {
      if (instance.sessionCookie == null) {
        continue;
      }
      final client = OrcaApiClient(
        baseUrl: instance.baseUrl,
        httpClient: httpClient,
        sessionCookie: instance.sessionCookie,
      );
      try {
        for (final workspace in await client.listWorkspaces()) {
          final now = await client.chatActivity(workspace.id);
          final key = '${instance.id}/${workspace.id}';
          final before = snapshots[key];
          snapshots[key] = snapshotOf(now);
          if (before == null || !notify) {
            continue;
          }
          final notices = diffActivity(
            before: before,
            now: now,
            settings: settings,
          );
          if (notices.isNotEmpty) {
            shown.addAll(
              await _describe(client, instance.id, workspace.id, notices),
            );
          }
        }
      } on OrcaException {
        // Server not reachable or signed out: keep what is remembered and try again at the next check.
        continue;
      }
    }
    await store.write(snapshotKey, jsonEncode(_snapshotsToJson(snapshots)));
    if (shown.isNotEmpty) {
      await sink.show(shown);
    }
  }

  Future<List<NoticeToShow>> _describe(
    OrcaApiClient client,
    String instanceId,
    String workspaceId,
    List<AttentionNotice> notices,
  ) async {
    final names = <String, String>{
      for (final project in await client.listProjects(workspaceId))
        project.id: project.name,
    };
    final result = <NoticeToShow>[];
    final titles = <String, Map<String, String>>{};
    for (final notice in notices) {
      final name = names[notice.projectId];
      if (name == null) {
        continue;
      }
      String? chatTitle;
      final chatId = notice.chatId;
      if (chatId != null) {
        final byId = titles[notice.projectId] ??= <String, String>{
          for (final chat in await _chatsOrEmpty(
            client,
            workspaceId,
            notice.projectId,
          ))
            chat.id: chat.title,
        };
        chatTitle = byId[chatId];
      }
      result.add((
        target: NotificationTarget(
          instanceId: instanceId,
          workspaceId: workspaceId,
          projectId: notice.projectId,
          chatId: chatId,
        ),
        event: notice.event,
        projectName: name,
        chatTitle: chatTitle,
      ));
    }
    return result;
  }

  Future<List<({String id, String title})>> _chatsOrEmpty(
    OrcaApiClient client,
    String workspaceId,
    String projectId,
  ) async {
    try {
      return [
        for (final chat in await client.listChats(workspaceId, projectId))
          (id: chat.id, title: chat.title),
      ];
    } on OrcaException {
      return const [];
    }
  }

  Future<Map<String, Map<String, ChatSnapshot>>> _loadSnapshots() async {
    final raw = await store.read(snapshotKey);
    if (raw == null) {
      return {};
    }
    try {
      final json = jsonDecode(raw);
      if (json is! Map<String, Object?>) {
        return {};
      }
      return {
        for (final MapEntry(:key, :value) in json.entries)
          if (value is Map<String, Object?>)
            key: {
              for (final MapEntry(key: chat, value: state) in value.entries)
                if (state case {
                  'reasons': final List<Object?> reasons,
                  'working': final bool working,
                })
                  chat: (
                    reasons: {
                      for (final reason in reasons)
                        if (reason is String) ?AttentionReason.fromWire(reason),
                    },
                    working: working,
                  ),
            },
      };
    } on FormatException {
      return {};
    }
  }

  Map<String, Object?> _snapshotsToJson(
    Map<String, Map<String, ChatSnapshot>> snapshots,
  ) => {
    for (final MapEntry(:key, :value) in snapshots.entries)
      key: {
        for (final MapEntry(key: chat, value: state) in value.entries)
          chat: {
            'reasons': [for (final reason in state.reasons) reason.wire],
            'working': state.working,
          },
      },
  };
}
