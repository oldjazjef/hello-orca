import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';

import '../support/fixtures.dart';

const String chatId = 'f2647586-97a8-4bac-8da4-f26374859607';

Map<String, Object?> chatJson() => {
  'id': chatId,
  'projectId': projectId,
  'title': 'Ideas',
  'createdByUserId': userId,
  'forkedFrom': null,
  'archived': false,
  'createdAt': timestamp,
  'lastMessageAt': timestamp,
};

void main() {
  late List<http.Request> requests;
  late int chatLoads;

  ProjectChatController controller() {
    requests = [];
    chatLoads = 0;
    final api = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      sessionCookie: 'sess',
      httpClient: MockClient((request) async {
        requests.add(request);
        final path = request.url.path;
        final Object body;
        if (path.endsWith('/chats')) {
          chatLoads++;
          body = {
            'chats': [chatJson()],
          };
        } else if (path.endsWith('/messages') && request.method == 'POST') {
          body = {...messageJson(), 'chatId': chatId};
        } else if (path.endsWith('/messages')) {
          body = {
            'messages': [messageJson()],
            'nextCursor': null,
          };
        } else {
          body = {
            'jobs': <Object?>[],
            'runners': <Object?>[],
            'candidates': <Object?>[],
            'images': <Object?>[],
          };
        }
        return http.Response(
          jsonEncode(body),
          200,
          headers: {'content-type': 'application/json'},
        );
      }),
    );
    return ProjectChatController(
      api: api,
      workspaceId: workspaceId,
      projectId: projectId,
    );
  }

  test(
    'the overview loads the separate chats; choosing one loads its messages',
    () async {
      final chat = controller();
      await chat.loadOverview();
      expect(chat.chats.single.title, 'Ideas');
      expect(chat.chatId, isNull);

      await chat.selectChat(chatId);
      expect(chat.selectedChat?.id, chatId);
      final load = requests.lastWhere(
        (request) => request.url.path.endsWith('/messages'),
      );
      expect(load.url.queryParameters['chatId'], chatId);

      await chat.send('Hello');
      final post = requests.last;
      expect(jsonDecode(post.body), containsPair('chatId', chatId));
    },
  );

  test('live messages land only in the chat that is shown', () async {
    final chat = controller();
    await chat.loadChannel(null);
    final other = ChatMessage.fromJson({
      ...messageJson(),
      'id': 'a3647586-97a8-4bac-8da4-f26374859607',
      'chatId': chatId,
    });
    chat.handleEvent(MessageCreatedEvent(projectId: projectId, message: other));
    expect(chat.timeline(null).messages, hasLength(1));

    await chat.selectChat(chatId);
    chat.handleEvent(MessageCreatedEvent(projectId: projectId, message: other));
    expect(
      chat.timeline(null).messages.map((message) => message.id),
      contains(other.id),
    );
  });

  test('board and chat events', () async {
    final chat = controller();
    const boardId = '33333333-3333-4333-8333-333333333333';
    chat.handleEvent(
      const BoardChangedEvent(
        projectId: projectId,
        boardId: boardId,
        version: 5,
      ),
    );
    expect(chat.boardVersion(boardId), 5);
    chat.handleEvent(
      const BoardChangedEvent(
        projectId: projectId,
        boardId: boardId,
        version: 3,
      ),
    );
    expect(chat.boardVersion(boardId), 5);
    expect(chat.boardVersion('44444444-4444-4444-8444-444444444444'), 0);
    final revision = chat.boardsRevision;
    chat.handleEvent(const BoardsChangedEvent(projectId: projectId));
    expect(chat.boardsRevision, revision + 1);

    chat.handleEvent(const ChatsChangedEvent(projectId: projectId));
    await Future<void>.delayed(Duration.zero);
    expect(chatLoads, 1);
  });
}
