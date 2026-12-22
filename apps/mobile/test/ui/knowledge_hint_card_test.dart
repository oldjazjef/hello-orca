import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/knowledge_hint_card.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';

import '../api/models/knowledge_graph_models_test.dart' show hintJson;
import '../support/fixtures.dart';
import '../support/localized_app.dart';

const String _entry = '11111111-1111-4111-8111-111111111111';

class _Actions implements KnowledgeHintActions {
  _Actions({this.error});

  final Object? error;
  final List<KnowledgeHintChoice> answers = [];

  @override
  Future<KnowledgeHint> answerHint(
    String hintId,
    KnowledgeHintChoice choice,
  ) async {
    answers.add(choice);
    final failure = error;
    if (failure != null) {
      throw failure;
    }
    return KnowledgeHint.fromJson({
      ...hintJson(
        status: switch (choice) {
          KnowledgeHintChoice.yes => 'applied',
          KnowledgeHintChoice.no => 'declined',
          KnowledgeHintChoice.never => 'never',
        },
      ),
      'appliedEntryIds': choice == KnowledgeHintChoice.yes
          ? [_entry, _entry]
          : <String>[],
      'answeredBy': 'Anna',
    });
  }
}

Widget card(
  KnowledgeHint hint, {
  KnowledgeHintActions? actions,
  List<KnowledgeHintEntry>? opened,
}) => localizedApp(
  home: Scaffold(
    body: SingleChildScrollView(
      child: KnowledgeHintCard(
        hint: hint,
        actions: actions,
        onOpenEntry: opened?.add,
      ),
    ),
  ),
);

void main() {
  testWidgets('a pending ask card offers three answers and shows the result', (
    tester,
  ) async {
    final actions = _Actions();
    await tester.pumpWidget(
      card(KnowledgeHint.fromJson(hintJson()), actions: actions),
    );
    expect(find.text('Related knowledge'), findsOneWidget);
    // Collapsed: the question and its buttons show, the entries do not.
    expect(find.text('Warnings combine colour with an icon'), findsNothing);
    await tester.tap(find.byKey(const Key('hint-toggle')));
    await tester.pumpAndSettle();
    expect(find.text('Warnings combine colour with an icon'), findsOneWidget);
    expect(find.text('from Workspace'), findsOneWidget);
    expect(find.text('Yes, apply'), findsOneWidget);
    expect(find.text('No'), findsOneWidget);
    expect(find.text('Never for this project'), findsOneWidget);

    await tester.tap(find.byKey(const Key('hint-yes')));
    await tester.pumpAndSettle();
    expect(actions.answers, [KnowledgeHintChoice.yes]);
    expect(
      find.text('Applied by Anna: 2 decisions created in this project.'),
      findsOneWidget,
    );
    expect(find.byKey(const Key('hint-yes')), findsNothing);
  });

  testWidgets('No and Never send their choice', (tester) async {
    for (final (key, expected, text) in [
      ('hint-no', KnowledgeHintChoice.no, 'Not applied.'),
      (
        'hint-never',
        KnowledgeHintChoice.never,
        'Will not be suggested in this project any more.',
      ),
    ]) {
      final actions = _Actions();
      await tester.pumpWidget(
        KeyedSubtree(
          key: ValueKey('card-$key'),
          child: card(KnowledgeHint.fromJson(hintJson()), actions: actions),
        ),
      );
      await tester.tap(find.byKey(Key(key)));
      await tester.pumpAndSettle();
      expect(actions.answers, [expected]);
      expect(find.text(text), findsOneWidget);
    }
  });

  testWidgets('an answer that was given already (409) is explained', (
    tester,
  ) async {
    final actions = _Actions(error: const ApiHttpException(409, 'Conflict'));
    await tester.pumpWidget(
      card(KnowledgeHint.fromJson(hintJson()), actions: actions),
    );
    await tester.tap(find.byKey(const Key('hint-no')));
    await tester.pumpAndSettle();
    expect(find.text('This card has already been answered.'), findsOneWidget);
    // The buttons stay, the message may update itself.
    expect(find.byKey(const Key('hint-no')), findsOneWidget);
  });

  testWidgets('another failure shows a plain message', (tester) async {
    final actions = _Actions(error: const ApiHttpException(500, 'Boom'));
    await tester.pumpWidget(
      card(KnowledgeHint.fromJson(hintJson()), actions: actions),
    );
    await tester.tap(find.byKey(const Key('hint-yes')));
    await tester.pumpAndSettle();
    expect(find.text('The answer could not be saved.'), findsOneWidget);
  });

  testWidgets('read-only: no buttons, the state still shows', (tester) async {
    await tester.pumpWidget(card(KnowledgeHint.fromJson(hintJson())));
    expect(find.byKey(const Key('hint-yes')), findsNothing);
    expect(find.byKey(const Key('hint-read-only')), findsOneWidget);
  });

  testWidgets('hints and auto cards only inform and open their entries', (
    tester,
  ) async {
    final opened = <KnowledgeHintEntry>[];
    await tester.pumpWidget(
      card(
        KnowledgeHint.fromJson(
          hintJson(mode: 'auto', stage: 'job', status: 'info'),
        ),
        actions: _Actions(),
        opened: opened,
      ),
    );
    expect(find.text('Related knowledge for this task'), findsOneWidget);
    // Only the heading until it is tapped.
    expect(find.byKey(const Key('hint-entry-$_entry')), findsNothing);
    expect(
      find.text('These approved entries apply to this work.'),
      findsNothing,
    );
    await tester.tap(find.byKey(const Key('hint-toggle')));
    await tester.pumpAndSettle();
    expect(
      find.text('These approved entries apply to this work.'),
      findsOneWidget,
    );
    expect(find.byKey(const Key('hint-yes')), findsNothing);
    await tester.tap(find.byKey(const Key('hint-entry-$_entry')));
    expect(opened.single.entryId, _entry);
  });

  testWidgets(
    'a system message with a hint shows the card instead of its text',
    (tester) async {
      await tester.pumpWidget(
        localizedApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: MessageTile(
                message: ChatMessage.fromJson(
                  messageJson(
                    kind: 'system',
                    body: 'Fallback text of the card',
                    knowledgeHint: hintJson(),
                  ),
                ),
                hintActions: _Actions(),
              ),
            ),
          ),
        ),
      );
      expect(find.byKey(const Key('knowledge-hint-card')), findsOneWidget);
      expect(find.text('Fallback text of the card'), findsNothing);
    },
  );

  testWidgets('a system message without a readable card keeps its text', (
    tester,
  ) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(
                kind: 'system',
                body: 'Fallback text of the card',
                knowledgeHint: {'unexpected': true},
              ),
            ),
          ),
        ),
      ),
    );
    expect(find.byKey(const Key('knowledge-hint-card')), findsNothing);
    expect(find.text('Fallback text of the card'), findsOneWidget);
  });
}
