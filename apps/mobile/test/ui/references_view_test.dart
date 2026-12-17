import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/references.dart';
import 'package:orca_mobile/src/ui/references_view.dart';

import '../support/localized_app.dart';

ProjectReference reference() => ProjectReference.fromJson({
  'slug': 'mira',
  'sheet': {
    'version': 1,
    'name': 'Mira',
    'kind': 'character',
    'description': 'A small cloud.',
    'traits': ['Round white cloud'],
    'palette': ['#7cc4f2', 'not-a-color'],
    'promptTemplate': 'Mira, {mood}',
  },
  'problem': null,
  'images': <Object?>[],
  'updatedAt': '2026-01-02T03:04:05.000Z',
});

void main() {
  test('hexColor accepts only #rrggbb', () {
    expect(hexColor('#7cc4f2'), const Color(0xFF7CC4F2));
    expect(hexColor('7cc4f2'), isNull);
    expect(hexColor('#fff'), isNull);
  });

  test('a missing files list counts as empty (older servers)', () {
    expect(reference().files, isEmpty);
    expect(reference().title, 'Mira');
  });

  testWidgets('shows sheet, rules and prompt', (tester) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: ReferencesView(
            load: () async => [reference()],
            bytes: (_) async => Uint8List(0),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Mira'), findsOneWidget);
    expect(find.text('Character'), findsOneWidget);
    expect(find.text('• Round white cloud'), findsOneWidget);
    expect(find.text('Mira, {mood}'), findsOneWidget);
  });

  testWidgets('empty list shows a hint', (tester) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: ReferencesView(
            load: () async => const <ProjectReference>[],
            bytes: (_) async => Uint8List(0),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('No references yet'), findsOneWidget);
  });
}
