import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';

import '../support/fixtures.dart';

http.Response json(Object body) => http.Response(
  jsonEncode(body),
  200,
  headers: {'content-type': 'application/json'},
);

void main() {
  late List<String> requests;

  ProjectChatController controllerFor(
    Map<String, Object?> Function(Uri url) respond,
  ) {
    requests = <String>[];
    final api = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      sessionCookie: 'sess',
      httpClient: MockClient((request) async {
        requests.add(request.url.toString());
        return json(respond(request.url));
      }),
    );
    return ProjectChatController(
      api: api,
      workspaceId: workspaceId,
      projectId: projectId,
    );
  }

  test(
    'lädt den Hauptkanal und merkt sich den Cursor für ältere Nachrichten',
    () async {
      final chat = controllerFor((url) {
        if (url.path.endsWith('/messages')) {
          return {
            'messages': [messageJson()],
            'nextCursor': '50',
          };
        }
        return {
          'jobs': <Object?>[],
          'runners': <Object?>[],
          'candidates': <Object?>[],
        };
      });
      await chat.loadChannel(null);
      final timeline = chat.timeline(null);
      expect(timeline.messages, hasLength(1));
      expect(timeline.nextCursor, '50');
      expect(timeline.loaded, isTrue);
    },
  );

  test(
    'Live-Nachricht wird nur in geladenen Kanälen eingefügt und dedupliziert',
    () async {
      final chat = controllerFor(
        (_) => {
          'messages': [messageJson()],
          'nextCursor': null,
        },
      );
      await chat.loadChannel(null);

      final event = MessageCreatedEvent(
        projectId: projectId,
        message: ChatMessage.fromJson(messageJson()),
      );
      chat.handleEvent(event);
      expect(chat.timeline(null).messages, hasLength(1));

      final other = MessageCreatedEvent(
        projectId: otherProjectId,
        message: ChatMessage.fromJson(messageJson()),
      );
      chat.handleEvent(other);
      expect(chat.timeline(null).messages, hasLength(1));

      final threaded = MessageCreatedEvent(
        projectId: projectId,
        message: ChatMessage.fromJson(messageJson(threadIdValue: threadId)),
      );
      chat.handleEvent(threaded);
      expect(chat.timeline(threadId).messages, isEmpty);
    },
  );

  test('Ausgabe-Ereignisse merken die höchste Sequenz je Job', () {
    final chat = controllerFor(
      (_) => {'messages': <Object?>[], 'nextCursor': null},
    );
    chat.handleEvent(
      JobOutputEvent(projectId: projectId, jobId: jobId, seq: 5),
    );
    chat.handleEvent(
      JobOutputEvent(projectId: projectId, jobId: jobId, seq: 3),
    );
    expect(chat.latestOutputSeq(jobId), 5);
  });
}

const String otherProjectId = '0a1b2c3d-4e5f-4061-8273-849a5b6c7d8e';
