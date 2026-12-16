import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';

import '../support/fixtures.dart';

http.Response json(Object body) => http.Response(
  jsonEncode(body),
  200,
  headers: {'content-type': 'application/json'},
);

const String fileId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

ProjectChatController controllerWith(List<http.Request> seen) {
  final api = OrcaApiClient(
    baseUrl: Uri.parse('https://orca.example.com'),
    sessionCookie: 'sess',
    httpClient: MockClient((request) async {
      seen.add(request);
      if (request.url.path.endsWith('/chat-uploads')) {
        return json({
          'id': fileId,
          'path': 'chat/foto.jpg',
          'mimeType': 'image/jpeg',
          'sizeBytes': 3,
        });
      }
      return json(messageJson(body: ''));
    }),
  );
  return ProjectChatController(
    api: api,
    workspaceId: workspaceId,
    projectId: projectId,
  );
}

void main() {
  test(
    'Senden mit Fotos lädt sie zuerst hoch und schickt ihre IDs mit',
    () async {
      final seen = <http.Request>[];
      final chat = controllerWith(seen);
      await chat.send(
        '',
        files: [
          (name: 'foto.jpg', bytes: Uint8List.fromList([1, 2, 3])),
        ],
      );
      expect(seen, hasLength(2));
      final upload = seen.first;
      expect(upload.method, 'PUT');
      expect(upload.url.queryParameters['name'], 'foto.jpg');
      expect(upload.headers['x-orca-upload'], isNotNull);
      expect(
        upload.headers['content-type'],
        startsWith('application/octet-stream'),
      );
      expect(upload.bodyBytes, [1, 2, 3]);
      final post = seen.last;
      expect(post.method, 'POST');
      expect(jsonDecode(post.body), {
        'body': '',
        'threadId': null,
        'fileIds': [fileId],
      });
    },
  );

  test(
    'neue Agent-Nachricht im Job-Thread wird die neueste Antwort der Karte',
    () {
      final chat = controllerWith(<http.Request>[]);
      chat.handleEvent(
        JobUpdatedEvent(projectId: projectId, job: Job.fromJson(jobJson())),
      );
      expect(chat.jobById(jobId)?.latestReply, isNull);

      ChatMessage message(String kind, String body) => ChatMessage.fromJson(
        messageJson(
          kind: kind,
          body: body,
          threadIdValue: threadId,
          jobIdValue: jobId,
        ),
      );

      chat.handleEvent(
        MessageCreatedEvent(
          projectId: projectId,
          message: message('agent', 'Fertig: **PR** offen'),
        ),
      );
      expect(chat.jobById(jobId)?.latestReply?.body, 'Fertig: **PR** offen');

      // Nachrichten von Menschen zählen nicht.
      chat.handleEvent(
        MessageCreatedEvent(
          projectId: projectId,
          message: message('human', 'Danke'),
        ),
      );
      expect(chat.jobById(jobId)?.latestReply?.body, 'Fertig: **PR** offen');
    },
  );
}
