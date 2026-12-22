import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/settings/team_draft.dart';
import 'package:orca_mobile/src/ui/settings/team_editor_screen.dart';

import '../support/localized_app.dart';

const _candidates = [
  ContextMentionCandidate(
    kind: ContextMentionKind.ref,
    key: 'mira',
    label: 'Mira',
  ),
  ContextMentionCandidate(
    kind: ContextMentionKind.board,
    key: 'ideas',
    label: 'Ideas',
  ),
  ContextMentionCandidate(
    kind: ContextMentionKind.file,
    key: 'drafts/my logo.png',
    label: 'my logo.png',
  ),
  ContextMentionCandidate(
    kind: ContextMentionKind.job,
    key: '12',
    label: 'Draw',
  ),
];

void main() {
  Future<Map<String, Object?>? Function()> pumpEditor(
    WidgetTester tester, {
    required bool inProject,
  }) async {
    Map<String, Object?>? saved;
    tester.view.physicalSize = const Size(1080, 3200);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      localizedApp(
        home: TeamEditorScreen(
          title: 'Team',
          initial: TeamDraft()
            ..name = 'Comics'
            ..handle = 'comics',
          providers: const [],
          loadCandidates: inProject ? () async => _candidates : null,
          onSave: (team) async => saved = team,
        ),
      ),
    );
    return () => saved;
  }

  testWidgets('a team prompt points to a file with @ and saves it', (
    tester,
  ) async {
    final saved = await pumpEditor(tester, inProject: true);
    await tester.enterText(find.byKey(const Key('team-goal')), 'Like @');
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const Key('mention-ref:')), findsOneWidget);
    expect(find.byKey(const Key('mention-board:')), findsOneWidget);
    expect(find.byKey(const Key('mention-job:')), findsNothing);

    await tester.tap(find.byKey(const Key('mention-file:')));
    await tester.pump();
    await tester.tap(
      find.byKey(const Key('mention-file:"drafts/my logo.png"')),
    );
    await tester.pump();
    expect(find.byKey(const Key('mention-ref:')), findsNothing);

    await tester.tap(find.byKey(const Key('team-save')));
    await tester.pumpAndSettle();
    expect(saved()?['goal'], 'Like @file:"drafts/my logo.png"');
  });

  testWidgets('name fields and templates have no suggestions', (tester) async {
    await pumpEditor(tester, inProject: true);
    await tester.enterText(find.byKey(const Key('team-name')), '@');
    await tester.pump();
    expect(find.byKey(const Key('mention-ref:')), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await pumpEditor(tester, inProject: false);
    await tester.enterText(find.byKey(const Key('team-goal')), '@');
    await tester.pump();
    expect(find.byKey(const Key('mention-ref:')), findsNothing);
  });
}
