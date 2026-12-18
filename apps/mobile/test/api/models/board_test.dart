import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';

import '../../support/fixtures.dart';

const String noteId = 'f2647586-97a8-4bac-8da4-000000000001';
const String strokeId = 'f2647586-97a8-4bac-8da4-000000000002';
const String futureId = 'f2647586-97a8-4bac-8da4-000000000003';

Map<String, Object?> element(String id, int z, Map<String, Object?> data) => {
  'id': id,
  'z': z,
  'data': data,
  'createdBy': {'kind': 'user', 'userId': userId, 'name': 'Anna'},
  'updatedBy': {'kind': 'user', 'userId': userId, 'name': 'Anna'},
  'createdAt': timestamp,
  'updatedAt': timestamp,
};

void main() {
  final board = BoardSnapshot.fromJson({
    'version': 4,
    'elements': [
      element(noteId, 2, {
        'kind': 'note',
        'x': 0,
        'y': 0,
        'w': 100,
        'h': 50,
        'text': 'Idea',
        'color': '#fff3bf',
      }),
      element(strokeId, 1, {
        'kind': 'stroke',
        'x': 200,
        'y': 100,
        'points': [
          [0, 0],
          [10, 20, 0.5],
        ],
        'color': '#1E1E1E',
        'size': 4,
      }),
      element(futureId, 3, {'kind': 'sticker', 'x': 0, 'y': 0}),
    ],
    'events': <Object?>[],
  });

  test('reads the elements and skips kinds the app does not know', () {
    expect(board.version, 4);
    expect(board.elements, hasLength(2));
    expect(board.ordered.map((element) => element.id), [strokeId, noteId]);
    final stroke =
        board.elements.firstWhere((element) => element.id == strokeId).data
            as BoardStroke;
    expect(stroke.color, 0xFF1E1E1E);
    expect(stroke.points.last, const Offset(10, 20));
  });

  test('bounds cover all elements', () {
    final bounds = board.bounds!;
    expect(bounds.left, 0);
    expect(bounds.top, 0);
    expect(bounds.right, 212);
    expect(bounds.bottom, 122);
  });

  test('changes replace, add and delete elements', () {
    final next = board.apply(
      BoardChanges.fromJson({
        'version': 6,
        'elements': [
          element(noteId, 2, {
            'kind': 'note',
            'x': 0,
            'y': 0,
            'w': 100,
            'h': 50,
            'text': 'Better idea',
            'color': '#fff3bf',
          }),
        ],
        'deleted': [strokeId],
        'events': <Object?>[],
        'reset': false,
      }),
    );
    expect(next.version, 6);
    expect(next.elements, hasLength(1));
    expect((next.elements.single.data as BoardNote).text, 'Better idea');
  });

  test('live events for the board and the chats', () {
    expect(
      ProjectServerMessage.fromJson({
        'type': 'boardChanged',
        'projectId': projectId,
        'version': 7,
      }),
      isA<BoardChangedEvent>()
          .having((event) => event.version, 'version', 7)
          .having((event) => event.boardId, 'boardId', null),
    );
    expect(
      ProjectServerMessage.fromJson({
        'type': 'boardChanged',
        'projectId': projectId,
        'boardId': projectId,
        'version': 2,
      }),
      isA<BoardChangedEvent>().having(
        (event) => event.boardId,
        'boardId',
        projectId,
      ),
    );
    expect(
      ProjectServerMessage.fromJson({
        'type': 'boardsChanged',
        'projectId': projectId,
      }),
      isA<BoardsChangedEvent>(),
    );
    expect(
      ProjectServerMessage.fromJson({
        'type': 'chatsChanged',
        'projectId': projectId,
      }),
      isA<ChatsChangedEvent>(),
    );
  });
}
