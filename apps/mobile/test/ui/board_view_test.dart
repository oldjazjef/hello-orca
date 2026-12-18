import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/ui/board_view.dart';

import '../support/localized_app.dart';

/// A row of [count] images, 700 apart.
BoardSnapshot imageRow(int count) => BoardSnapshot(
  version: 1,
  elements: [
    for (var i = 0; i < count; i++)
      BoardElement(
        id: 'element-$i',
        z: i,
        data: BoardImage(
          rect: Rect.fromLTWH(i * 700, 0, 640, 480),
          fileId: 'file-$i',
          path: 'board/$i.png',
        ),
        createdBy: const FileAuthor(name: 'Eme', agent: false),
        updatedAt: DateTime.utc(2026, 12, 18),
      ),
  ],
);

void main() {
  testWidgets('loads only images in view and big enough to see', (
    tester,
  ) async {
    final requested = <String>[];
    final board = imageRow(100);
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: BoardView(
            load: () async => board,
            changes: (_) async => throw UnimplementedError(),
            imageBytes: (fileId) {
              requested.add(fileId);
              return Completer<Uint8List>().future;
            },
            liveVersion: 1,
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();

    // The whole row fits: every image is a few pixels wide, nothing loads yet.
    expect(requested, isEmpty);

    // Zoomed to 100 % at the end of the row: only the images in and next to the view load.
    requested.clear();
    final viewer = tester.widget<InteractiveViewer>(
      find.byType(InteractiveViewer),
    );
    viewer.transformationController!.value = Matrix4.translationValues(
      -99 * 700,
      0,
      0,
    );
    await tester.pump();
    expect(requested, contains('file-99'));
    expect(requested.length, lessThan(5));
  });

  testWidgets('loads nothing while images are too small to see', (
    tester,
  ) async {
    final requested = <String>[];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: BoardView(
            load: () async => imageRow(3),
            changes: (_) async => throw UnimplementedError(),
            imageBytes: (fileId) {
              requested.add(fileId);
              return Completer<Uint8List>().future;
            },
            liveVersion: 1,
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(requested, hasLength(3));

    requested.clear();
    final viewer = tester.widget<InteractiveViewer>(
      find.byType(InteractiveViewer),
    );
    viewer.transformationController!.value = Matrix4.diagonal3Values(
      0.01,
      0.01,
      1,
    );
    await tester.pump();
    expect(requested, isEmpty);
    expect(find.byType(FutureBuilder<Uint8List>), findsNothing);
  });
}
