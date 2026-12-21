import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/settings/team_draft.dart';
import 'package:orca_mobile/src/ui/settings/team_editor_screen.dart';

import '../support/localized_app.dart';

void main() {
  testWidgets('adds an agent and saves the team', (tester) async {
    Map<String, Object?>? saved;
    // A tall phone, so the whole form fits without scrolling.
    tester.view.physicalSize = const Size(1080, 3200);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      localizedApp(
        home: TeamEditorScreen(
          title: 'New template',
          initial: TeamDraft(),
          providers: const [],
          onSave: (team) async => saved = team,
        ),
      ),
    );

    // Empty team: saving shows the problems and sends nothing.
    await tester.tap(find.byKey(const Key('team-save')));
    await tester.pump();
    expect(saved, isNull);
    expect(find.text('Required.'), findsNWidgets(2));
    // Let the hint at the bottom disappear again.
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('team-name')), 'Comics');
    await tester.enterText(find.byKey(const Key('team-handle')), 'comics');

    await tester.ensureVisible(find.byKey(const Key('agent-add')));
    await tester.tap(find.byKey(const Key('agent-add')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('agent-name')), 'Artist');
    await tester.enterText(find.byKey(const Key('agent-handle')), 'comics');
    await tester.tap(find.byKey(const Key('agent-done')));
    await tester.pump();
    // The handle is the team's: the agent editor stays open with the problem.
    expect(find.text('This handle is used more than once.'), findsOneWidget);
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('agent-handle')), 'artist');
    await tester.ensureVisible(find.text('opus'));
    await tester.tap(find.text('opus'));
    await tester.tap(find.byKey(const Key('agent-done')));
    await tester.pumpAndSettle();
    expect(find.text('Artist'), findsOneWidget);

    await tester.tap(find.byKey(const Key('team-save')));
    await tester.pumpAndSettle();
    expect(saved?['handle'], 'comics');
    final agents = saved?['agents'] as List<Object?>?;
    expect(agents, [
      {
        'name': 'Artist',
        'handle': 'artist',
        'rolePrompt': '',
        'capability': 'claude',
        'repositoryAliases': <String>[],
        'permissions': {'mode': 'edit', 'allowedCommands': <String>[]},
        'model': 'opus',
        'effort': null,
        'providerId': null,
      },
    ]);
  });
}
