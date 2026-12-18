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
    'context': 'Mascot of the weather app.',
    'decisions': [
      {
        'at': '2026-01-02T03:04:05.000Z',
        'by': 'Eme',
        'decision': 'No rain drops',
        'reason': 'Looked sad.',
      },
      {'broken': true},
    ],
    'history': [
      {
        'at': '2026-01-01T10:00:00.000Z',
        'by': 'Eme',
        'kind': 'created',
        'text': 'Mira',
      },
      {
        'at': '2026-01-02T10:00:00.000Z',
        'by': 'Agent (job #3)',
        'kind': 'edited',
        'text': '',
        'fields': ['description', 'palette'],
      },
    ],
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

  test('reads context, decisions and history; skips broken entries', () {
    final sheet = reference().sheet!;
    expect(sheet.context, 'Mascot of the weather app.');
    expect(sheet.decisions.map((d) => d.decision), ['No rain drops']);
    expect(sheet.history.map((e) => e.kind), [
      ReferenceHistoryKind.created,
      ReferenceHistoryKind.edited,
    ]);
    expect(sheet.history.last.fields, ['description', 'palette']);
  });

  test('older sheets without the new fields still load', () {
    final sheet = ReferenceSheet.fromJson({
      'name': 'Old',
      'kind': 'style',
      'description': '',
      'traits': <Object?>[],
      'palette': <Object?>[],
      'promptTemplate': '',
    });
    expect(sheet.context, isEmpty);
    expect(sheet.decisions, isEmpty);
    expect(sheet.history, isEmpty);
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
    expect(find.text('Mascot of the weather app.'), findsOneWidget);
    expect(find.text('• No rain drops'), findsOneWidget);
    expect(find.text('Why: Looked sad.'), findsOneWidget);
    expect(find.text('History (2 entries)'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('reference-history')));
    await tester.tap(find.text('History (2 entries)'));
    await tester.pumpAndSettle();
    expect(find.text('Edited: description, colors'), findsOneWidget);
    expect(find.textContaining('Agent (job #3)'), findsOneWidget);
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
