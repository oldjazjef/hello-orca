import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/ui/files_view.dart';

import '../support/localized_app.dart';

String _id(int n) => '8a1b2c3d-4e5f-4a6b-8c7d-${n.toString().padLeft(12, '0')}';

Map<String, Object?> _file(int n, String path) => {
  'id': _id(n),
  'path': path,
  'mimeType': 'application/pdf',
  'sizeBytes': 10,
  'updatedBy': {'kind': 'user', 'userId': null, 'name': 'Eme'},
  'updatedAt': '2026-12-22T08:00:00.000Z',
};

ProjectFileListResponse _list() => ProjectFileListResponse.fromJson({
  'files': [
    _file(1, 'art/run.pdf'),
    _file(2, 'final/old.pdf'),
    _file(3, 'logo.pdf'),
    _file(4, 'notes.pdf'),
  ],
  'references': [
    {'fileId': _id(1), 'slug': 'mira', 'name': 'Mira'},
    {'fileId': _id(3), 'slug': 'mira', 'name': 'Mira'},
    {'fileId': _id(3), 'slug': 'brand', 'name': 'Brand'},
  ],
  'usedBytes': 40,
  'quotaBytes': 1000,
});

void main() {
  late List<List<Map<String, Object?>>> moves;

  Future<void> show(WidgetTester tester, {bool readOnly = false}) async {
    moves = [];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: FilesView(
            load: () async => _list(),
            bytes: (_) async => Uint8List(0),
            zip: readOnly ? null : (_, _) async => Uint8List(0),
            move: readOnly
                ? null
                : (items) async {
                    moves.add([for (final item in items) item.toJson()]);
                    return MoveFilesResponse(
                      movedFiles: items.length,
                      updatedReferences: const ['Mira'],
                    );
                  },
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('labels files and folders that references use', (tester) async {
    await show(tester);
    expect(find.text('Reference: Mira'), findsOneWidget);
    expect(find.text('2 references'), findsOneWidget);
    expect(find.byKey(const Key('files-reference')), findsNWidgets(2));
  });

  testWidgets('renames a file and says which references were updated', (
    tester,
  ) async {
    await show(tester);
    await tester.longPress(find.text('logo.pdf'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('files-rename')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Used by: Mira, Brand'), findsOneWidget);

    final input = find.byKey(const Key('files-move-input'));
    final submit = find.byKey(const Key('files-move-submit'));
    await tester.enterText(input, 'notes.pdf');
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(find.text('“notes.pdf” already exists.'), findsOneWidget);
    await tester.enterText(input, 'brand.pdf');
    await tester.tap(submit);
    await tester.pumpAndSettle();
    expect(moves, [
      [
        {'kind': 'file', 'fileId': _id(3), 'to': 'brand.pdf'},
      ],
    ]);
    expect(find.text('1 file moved. Paths updated in: Mira.'), findsOneWidget);
    expect(find.byKey(const Key('files-selection-bar')), findsNothing);
  });

  testWidgets('moves a folder and a file into another folder', (tester) async {
    await show(tester);
    await tester.longPress(find.text('art'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('notes.pdf'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('files-rename')), findsNothing);
    await tester.tap(find.byKey(const Key('files-move')));
    await tester.pumpAndSettle();
    final dialog = find.byType(AlertDialog);
    expect(
      find.descendant(of: dialog, matching: find.text('art')),
      findsNothing,
    );
    await tester.enterText(find.byKey(const Key('files-move-input')), 'art/x');
    await tester.tap(find.byKey(const Key('files-move-submit')));
    await tester.pumpAndSettle();
    expect(
      find.text('The folder “art” cannot be moved into itself.'),
      findsOneWidget,
    );
    await tester.tap(
      find.descendant(
        of: dialog,
        matching: find.widgetWithText(ListTile, 'final'),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('files-move-submit')));
    await tester.pumpAndSettle();
    expect(moves, [
      [
        {'kind': 'folder', 'from': 'art', 'to': 'final/art'},
        {'kind': 'file', 'fileId': _id(4), 'to': 'final/notes.pdf'},
      ],
    ]);
  });

  testWidgets('a read-only project cannot select', (tester) async {
    await show(tester, readOnly: true);
    await tester.longPress(find.text('logo.pdf'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('files-selection-bar')), findsNothing);
  });
}
