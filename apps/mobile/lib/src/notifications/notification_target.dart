import 'dart:convert';

import 'package:orca_mobile/src/core/wire.dart';

/// Where tapping a notification leads: the chat of a project on a saved server.
class NotificationTarget {
  const NotificationTarget({
    required this.instanceId,
    required this.workspaceId,
    required this.projectId,
    this.chatId,
  });

  /// Reads a notification payload; `null` for anything that is not one of ours.
  static NotificationTarget? tryParse(String? payload) {
    if (payload == null) {
      return null;
    }
    try {
      return switch (jsonDecode(payload)) {
        {
          'instanceId': String instanceId,
          'workspaceId': String workspaceId,
          'projectId': String projectId,
          'chatId': String? chatId,
        }
            when instanceId.isNotEmpty &&
                isUuid(workspaceId) &&
                isUuid(projectId) &&
                (chatId == null || isUuid(chatId)) =>
          NotificationTarget(
            instanceId: instanceId,
            workspaceId: workspaceId,
            projectId: projectId,
            chatId: chatId,
          ),
        _ => null,
      };
    } on FormatException {
      return null;
    }
  }

  final String instanceId;
  final String workspaceId;
  final String projectId;

  /// `null` = main chat.
  final String? chatId;

  String toPayload() => jsonEncode({
    'instanceId': instanceId,
    'workspaceId': workspaceId,
    'projectId': projectId,
    'chatId': chatId,
  });
}
