import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/ui/boards_tab.dart';

import '../support/localized_app.dart';

const _first = '11111111-1111-4111-8111-111111111111';
const _second = '22222222-2222-4222-8222-222222222222';

BoardInfo _info(String id, String name, int count) => BoardInfo.fromJson({
  'id': id,
  'name': name,
  'elementCount': count,
  'createdAt': '2026-12-18T10:00:00.000Z',
  'updatedAt': '2026-12-18T10:00:00.000Z',
});

final class _FakeSource implements BoardsSource {
  final List<BoardInfo> boards = [_info(_first, 'Board', 0)];
  final List<String> loaded = [];

  @override
  Future<List<BoardInfo>> listBoards() async => [...boards];

  @override
  Future<BoardInfo> createBoard(String name) async {
    final board = _info(_second, name, 0);
    boards.add(board);
    return board;
  }

  @override
  Future<BoardInfo> renameBoard(String boardId, String name) async {
    final index = boards.indexWhere((board) => board.id == boardId);
    boards[index] = _info(boardId, name, boards[index].elementCount);
    return boards[index];
  }

  @override
  Future<void> deleteBoard(String boardId) async =>
      boards.removeWhere((board) => board.id == boardId);

  @override
  Future<BoardSnapshot> getBoard(String boardId) async {
    loaded.add(boardId);
    return BoardSnapshot.fromJson({'version': 0, 'elements': <Object?>[]});
  }

  @override
  Future<BoardChanges> boardChanges(String boardId, int since) async =>
      BoardChanges.fromJson({
        'version': since,
        'elements': <Object?>[],
        'deleted': <Object?>[],
        'reset': false,
      });

  @override
  Future<Uint8List> imageBytes(String fileId) async => Uint8List(0);

  @override
  int liveVersion(String boardId) => 0;
}

void main() {
  testWidgets('creates, switches, renames and deletes boards', (tester) async {
    final source = _FakeSource();
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: BoardsTab(
            projectId: 'p1',
            source: source,
            readOnly: false,
            listRevision: 0,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Board'), findsOneWidget);
    expect(source.loaded, [_first]);

    await tester.tap(find.byKey(const ValueKey('board-picker')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('board-new')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('board-name-field')),
      'Sketches',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('board-name-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Sketches'), findsOneWidget);
    expect(source.loaded.last, _second);

    await tester.tap(find.byKey(const ValueKey('board-picker')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('board-rename')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('board-name-field')),
      'Ideas',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('board-name-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Ideas'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('board-picker')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('board-delete')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('board-delete-confirm')));
    await tester.pumpAndSettle();
    expect(source.boards.map((board) => board.name), ['Board']);
    expect(find.text('Board'), findsOneWidget);
    expect(source.loaded.last, _first);
  });

  testWidgets('read only: boards can be switched but not managed', (
    tester,
  ) async {
    final source = _FakeSource()..boards.add(_info(_second, 'Ideas', 3));
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: BoardsTab(
            projectId: 'p2',
            source: source,
            readOnly: true,
            listRevision: 0,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('board-picker')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('board-new')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('board-entry-$_second')));
    await tester.pumpAndSettle();
    expect(find.text('Ideas'), findsOneWidget);
    expect(source.loaded.last, _second);
  });

  test('parses boardChanged with board and boardsChanged', () {
    final changed = ProjectServerMessage.fromJson({
      'type': 'boardChanged',
      'projectId': _first,
      'boardId': _second,
      'version': 3,
    });
    expect(changed, isA<BoardChangedEvent>());
    expect((changed as BoardChangedEvent).boardId, _second);
    final old = ProjectServerMessage.fromJson({
      'type': 'boardChanged',
      'projectId': _first,
      'version': 3,
    });
    expect((old as BoardChangedEvent).boardId, isNull);
    expect(
      ProjectServerMessage.fromJson({
        'type': 'boardsChanged',
        'projectId': _first,
      }),
      isA<BoardsChangedEvent>(),
    );
  });
}
