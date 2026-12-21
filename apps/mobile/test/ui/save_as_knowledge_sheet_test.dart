import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/save_as_knowledge_sheet.dart';

import '../api/models/knowledge_models_test.dart' show entryJson;
import '../support/fixtures.dart';
import '../support/localized_app.dart';

void main() {
  final message = ChatMessage.fromJson(
    messageJson(body: 'We always cache forecasts for six hours.'),
  );

  Widget app(SaveAsKnowledge save, {bool menu = true}) => localizedApp(
    home: Scaffold(
      body: Builder(
        builder: (context) => MessageTile(
          message: message,
          onLongPress: menu
              ? () => showMessageMenu(context, message: message, save: save)
              : null,
        ),
      ),
    ),
  );

  testWidgets('long press opens the menu, the sheet saves kind and title', (
    tester,
  ) async {
    KnowledgeKind? savedKind;
    String? savedTitle;
    await tester.pumpWidget(
      app((message, kind, title) async {
        savedKind = kind;
        savedTitle = title;
        return KnowledgeEntry.fromJson(entryJson(status: 'proposed'));
      }),
    );
    await tester.longPress(find.text('Anna'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('message-save-knowledge')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-save-kind-rule')));
    await tester.enterText(
      find.byKey(const Key('knowledge-save-title')),
      'Cache six hours',
    );
    await tester.tap(find.byKey(const Key('knowledge-save')));
    await tester.pumpAndSettle();
    expect(savedKind, KnowledgeKind.rule);
    expect(savedTitle, 'Cache six hours');
    expect(
      find.text('Saved as knowledge. It waits for a review.'),
      findsOneWidget,
    );
  });

  testWidgets('the title field stops at the limit of the server', (
    tester,
  ) async {
    await tester.pumpWidget(
      app((message, kind, title) async => KnowledgeEntry.fromJson(entryJson())),
    );
    await tester.longPress(find.text('Anna'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('message-save-knowledge')));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('knowledge-save-title')),
      'a' * 250,
    );
    final field = tester.widget<TextField>(
      find.byKey(const Key('knowledge-save-title')),
    );
    expect(field.controller!.text.length, 200);
  });

  testWidgets('a refusal stays in the sheet with a plain message', (
    tester,
  ) async {
    await tester.pumpWidget(
      app((message, kind, title) async {
        throw const ApiHttpException(403, 'Forbidden');
      }),
    );
    await tester.longPress(find.text('Anna'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('message-save-knowledge')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-save')));
    await tester.pumpAndSettle();
    expect(
      find.text('You are not allowed to review entries in this project.'),
      findsOneWidget,
    );
    expect(find.byKey(const Key('knowledge-save')), findsOneWidget);
  });

  testWidgets('without a handler (read-only project) there is no menu', (
    tester,
  ) async {
    await tester.pumpWidget(
      app((m, k, t) async => throw StateError('x'), menu: false),
    );
    await tester.longPress(find.text('Anna'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('message-save-knowledge')), findsNothing);
  });
}
