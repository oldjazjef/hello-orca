import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/gestures.dart' show PointerScrollEvent;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/ui/board_view.dart';

import '../support/localized_app.dart';

const _author = FileAuthor(name: 'Eme', agent: false);

BoardElement _element(String id, int z, BoardElementData data) => BoardElement(
  id: id,
  z: z,
  data: data,
  createdBy: _author,
  updatedAt: DateTime.utc(2026, 12, 18),
);

/// A row of [count] images, 700 apart.
BoardSnapshot imageRow(int count) => BoardSnapshot(
  version: 1,
  elements: [
    for (var i = 0; i < count; i++)
      _element(
        'element-$i',
        i,
        BoardImage(
          rect: Rect.fromLTWH(i * 700, 0, 640, 480),
          fileId: 'file-$i',
          path: 'board/$i.png',
        ),
      ),
  ],
);

/// A fake server for the editor: records the operations and answers like the server (one version per operation).
class _FakeServer {
  _FakeServer(this.version);

  int version;
  final List<List<BoardOp>> sent = <List<BoardOp>>[];

  Future<BoardChanges> send(List<BoardOp> ops) async {
    sent.add(ops);
    version += ops.length;
    return BoardChanges(
      version: version,
      elements: [
        for (final op in ops)
          if (op case BoardCreateOp(:final id, :final element))
            _element(id, version, element),
      ],
      deleted: [
        for (final op in ops)
          if (op case BoardDeleteOp(:final id)) id,
      ],
      reset: false,
    );
  }

  List<BoardOp> get all => [for (final ops in sent) ...ops];
}

Future<TransformationController> _pumpBoard(
  WidgetTester tester, {
  required BoardSnapshot board,
  _FakeServer? server,
  BoardImageLoader? imageBytes,
}) async {
  final controller = TransformationController();
  await tester.pumpWidget(
    localizedApp(
      home: Scaffold(
        body: BoardView(
          load: () async => board,
          changes: (_) async => throw UnimplementedError(),
          imageBytes: imageBytes ?? (_, _) => Completer<Uint8List>().future,
          liveVersion: board.version,
          controller: controller,
          editor: server == null
              ? null
              : BoardEditor(
                  send: server.send,
                  pickPhotos: (_) async => const [],
                  upload: (_, _) async => throw UnimplementedError(),
                ),
        ),
      ),
    ),
  );
  await tester.pump();
  await tester.pump();
  return controller;
}

void main() {
  testWidgets('loads only images in view and big enough to see', (
    tester,
  ) async {
    final requested = <String>[];
    final controller = await _pumpBoard(
      tester,
      board: imageRow(100),
      imageBytes: (fileId, _) {
        requested.add(fileId);
        return Completer<Uint8List>().future;
      },
    );

    // The whole row fits: every image is a few pixels wide, nothing loads yet.
    expect(requested, isEmpty);

    // Zoomed to 100 % at the end of the row: only the images in and next to the view load.
    controller.value = Matrix4.translationValues(-99 * 700, 0, 0);
    await tester.pump();
    expect(requested, contains('file-99'));
    expect(requested.length, lessThan(5));
  });

  testWidgets('loads nothing while images are too small to see', (
    tester,
  ) async {
    final requested = <String>[];
    final controller = await _pumpBoard(
      tester,
      board: imageRow(3),
      imageBytes: (fileId, _) {
        requested.add(fileId);
        return Completer<Uint8List>().future;
      },
    );
    expect(requested, hasLength(3));

    requested.clear();
    controller.value = Matrix4.diagonal3Values(0.01, 0.01, 1);
    await tester.pump();
    expect(requested, isEmpty);
  });

  testWidgets('loads sharper versions when zooming in, up to the original', (
    tester,
  ) async {
    final widths = <int?>[];
    final controller = await _pumpBoard(
      tester,
      board: imageRow(1),
      imageBytes: (_, width) {
        widths.add(width);
        return Completer<Uint8List>().future;
      },
    );
    // Zoomed out a bit: a small preview is enough.
    controller.value = Matrix4.diagonal3Values(0.1, 0.1, 1);
    await tester.pump();
    expect(widths.last, 256);

    // Far in: one image fills many screens, so the original is loaded.
    controller.value = Matrix4.identity()
      ..scaleByDouble(20, 20, 1, 1)
      ..translateByDouble(-300, -200, 0, 1);
    await tester.pump();
    expect(widths.last, isNull);
  });

  test('preview width grows with the size on screen', () {
    expect(previewWidthFor(100, 2), 256);
    expect(previewWidthFor(400, 2), 1024);
    expect(previewWidthFor(800, 2), 1600);
    expect(previewWidthFor(900, 2), isNull);
  });

  testWidgets('read only: no toolbar', (tester) async {
    await _pumpBoard(tester, board: imageRow(1));
    expect(find.byKey(const ValueKey('board-tool-pen')), findsNothing);
  });

  testWidgets('draws a stroke with one finger', (tester) async {
    final server = _FakeServer(1);
    await _pumpBoard(tester, board: imageRow(1), server: server);
    await tester.tap(find.byKey(const ValueKey('board-tool-pen')));
    await tester.pump();

    final gesture = await tester.startGesture(const Offset(100, 200));
    for (var i = 1; i <= 10; i++) {
      await gesture.moveTo(Offset(100 + i * 10, 200 + i * 5));
      await tester.pump();
    }
    await gesture.up();
    await tester.pump();

    final op = server.all.single as BoardCreateOp;
    final stroke = op.element as BoardStroke;
    expect(stroke.points.length, greaterThan(5));
    // The stroke starts where the finger went down, not where the drag was recognized.
    expect(stroke.points.first, Offset.zero);
    expect(op.toJson()['element'], containsPair('kind', 'stroke'));

    // Undo deletes it again.
    await tester.tap(find.byKey(const ValueKey('board-undo')));
    await tester.pump();
    expect(server.all.last, isA<BoardDeleteOp>());
  });

  testWidgets('two fingers zoom instead of drawing', (tester) async {
    final server = _FakeServer(1);
    final controller = await _pumpBoard(
      tester,
      board: imageRow(1),
      server: server,
    );
    await tester.tap(find.byKey(const ValueKey('board-tool-pen')));
    await tester.pump();
    final before = controller.value.storage[0];

    final first = await tester.startGesture(const Offset(150, 300));
    await tester.pump();
    final second = await tester.startGesture(const Offset(250, 300));
    await tester.pump();
    for (var i = 1; i <= 8; i++) {
      await first.moveTo(Offset(150 - i * 10, 300));
      await second.moveTo(Offset(250 + i * 10, 300));
      await tester.pump();
    }
    await first.up();
    await second.up();
    await tester.pump();

    expect(controller.value.storage[0], greaterThan(before * 1.5));
    expect(server.sent, isEmpty);
  });

  testWidgets('places a note with text', (tester) async {
    final server = _FakeServer(1);
    await _pumpBoard(tester, board: imageRow(1), server: server);
    await tester.tap(find.byKey(const ValueKey('board-tool-note')));
    await tester.pump();
    await tester.tapAt(const Offset(200, 300));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const ValueKey('board-text-input')),
      'Idee',
    );
    await tester.tap(find.byKey(const ValueKey('board-text-save')));
    await tester.pumpAndSettle();

    final op = server.all.single as BoardCreateOp;
    final note = op.element as BoardNote;
    expect(note.text, 'Idee');
    expect(find.text('Idee'), findsOneWidget);
  });

  testWidgets('selects, moves and deletes an element', (tester) async {
    final server = _FakeServer(1);
    final controller = await _pumpBoard(
      tester,
      board: imageRow(1),
      server: server,
    );
    controller.value = Matrix4.identity();
    await tester.pump();

    // Tap selects the image (at 0,0 – 640×480 on the board).
    await tester.tapAt(const Offset(100, 100));
    await tester.pump();
    expect(find.byKey(const ValueKey('board-selection')), findsOneWidget);

    // Dragging the selected image moves it.
    await tester.dragFrom(const Offset(100, 100), const Offset(60, 40));
    await tester.pump();
    final move = server.all.single as BoardUpdateOp;
    expect(move.patch['x'], greaterThan(30));

    await tester.tap(find.byKey(const ValueKey('board-delete-element')));
    await tester.pump();
    expect(server.all.last, isA<BoardDeleteOp>());
    expect(find.byKey(const ValueKey('board-selection')), findsNothing);
  });

  testWidgets('erases what the finger passes over', (tester) async {
    final server = _FakeServer(1);
    final board = BoardSnapshot(
      version: 1,
      elements: [
        _element(
          'a0000000-0000-4000-8000-000000000001',
          1,
          const BoardStroke(
            origin: Offset(100, 100),
            points: [Offset.zero, Offset(200, 0)],
            color: 0xFF1E1E1E,
            size: 4,
          ),
        ),
        _element(
          'a0000000-0000-4000-8000-000000000002',
          2,
          const BoardStroke(
            origin: Offset(100, 300),
            points: [Offset.zero, Offset(200, 0)],
            color: 0xFF1E1E1E,
            size: 4,
          ),
        ),
      ],
    );
    final controller = await _pumpBoard(tester, board: board, server: server);
    controller.value = Matrix4.identity();
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('board-tool-eraser')));
    await tester.pump();

    final gesture = await tester.startGesture(const Offset(150, 60));
    for (var y = 70; y <= 150; y += 10) {
      await gesture.moveTo(Offset(150, y.toDouble()));
      await tester.pump();
    }
    await gesture.up();
    await tester.pump();

    final deleted = server.all.whereType<BoardDeleteOp>().map((op) => op.id);
    expect(deleted, ['a0000000-0000-4000-8000-000000000001']);
  });

  testWidgets('tapping a comment pin opens it, replies go to the server', (
    tester,
  ) async {
    final server = _FakeServer(1);
    final board = BoardSnapshot(
      version: 1,
      elements: [
        _element(
          'a0000000-0000-4000-8000-000000000003',
          1,
          const BoardNote(
            rect: Rect.fromLTWH(0, 0, 400, 400),
            text: 'Unten',
            color: 0xFFFFF3BF,
          ),
        ),
        _element(
          'a0000000-0000-4000-8000-000000000004',
          2,
          const BoardComment(
            position: Offset(200, 200),
            text: 'Frage',
            resolved: false,
            replies: [],
          ),
        ),
      ],
    );
    final controller = await _pumpBoard(tester, board: board, server: server);
    controller.value = Matrix4.identity();
    await tester.pump();
    await tester.tapAt(const Offset(216, 184));
    await tester.pumpAndSettle();
    expect(find.text('Frage'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('comment-reply')), 'Ja');
    await tester.tap(find.byKey(const ValueKey('comment-send')));
    await tester.pumpAndSettle();
    expect(server.all.single, isA<BoardReplyOp>());
  });

  testWidgets('the mouse wheel zooms', (tester) async {
    final controller = await _pumpBoard(tester, board: imageRow(1));
    final before = controller.value.storage[0];
    await tester.sendEventToBinding(
      const PointerScrollEvent(
        position: Offset(200, 200),
        scrollDelta: Offset(0, -300),
      ),
    );
    await tester.pump();
    expect(controller.value.storage[0], greaterThan(before));
  });

  test('operations serialize like the protocol', () {
    const note = BoardNote(
      rect: Rect.fromLTWH(10, 20, 200, 200),
      text: 'Hallo',
      color: 0xFFFFF3BF,
    );
    expect(note.toJson(), {
      'kind': 'note',
      'x': 10.0,
      'y': 20.0,
      'w': 200.0,
      'h': 200.0,
      'text': 'Hallo',
      'color': '#fff3bf',
    });
    expect(BoardUpdateOp('id', movePatch(const Offset(1.26, 2))).toJson(), {
      'op': 'update',
      'id': 'id',
      'patch': {'x': 1.3, 'y': 2.0},
    });
    expect(
      boardImagePath(
        'Mein Foto (1).jpg',
        DateTime.utc(2026, 12, 21),
        'ab12cd34',
      ),
      'board/2026-12-21/ab12cd34-Mein-Foto-1-.jpg',
    );
    expect(fitBoardImage(1280, 800), const Size(640, 400));
    expect(newBoardId(), matches(RegExp(r'^[0-9a-f-]{36}$')));
    expect(isUuidLike(newBoardId()), isTrue);
  });

  test('uploaded file parses', () {
    expect(
      UploadedFile.fromJson({
        'id': 'a0000000-0000-4000-8000-000000000001',
        'path': 'board/x.png',
        'mimeType': 'image/png',
        'sizeBytes': 3,
      }).path,
      'board/x.png',
    );
  });
}

bool isUuidLike(String value) => RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
).hasMatch(value);
