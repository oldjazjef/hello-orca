import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/ui/home_screen.dart';

import '../support/localized_app.dart';

const _projectId = '33333333-3333-4333-8333-333333333333';
const _otherId = '55555555-5555-4555-8555-555555555555';

final _project = Project(
  id: _projectId,
  workspaceId: '0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01',
  name: 'Game',
  description: '',
  createdAt: DateTime.utc(2026, 12, 5),
  archivedAt: null,
);

Widget _card(ProjectActivity? activity, {Locale? locale}) => localizedApp(
  home: Scaffold(
    body: ProjectCard(project: _project, activity: activity, onTap: () {}),
  ),
  locale: locale ?? const Locale('en'),
);

void main() {
  test('merges the chats of a project and leaves out quiet ones', () {
    final merged = projectActivities(const [
      ChatActivity(
        projectId: _projectId,
        chatId: null,
        reasons: {AttentionReason.conflict, AttentionReason.question},
        working: false,
      ),
      ChatActivity(
        projectId: _projectId,
        chatId: _otherId,
        reasons: {},
        working: true,
      ),
      ChatActivity(
        projectId: _otherId,
        chatId: null,
        reasons: {},
        working: false,
      ),
    ]);
    expect(merged.keys, [_projectId]);
    expect(merged[_projectId]!.reasons, [
      AttentionReason.question,
      AttentionReason.conflict,
    ]);
    expect(merged[_projectId]!.working, isTrue);
  });

  testWidgets('shows that the project waits on you and is running', (
    tester,
  ) async {
    await tester.pumpWidget(
      _card(
        const ProjectActivity(
          reasons: [AttentionReason.question, AttentionReason.approval],
          working: true,
        ),
      ),
    );
    expect(find.text('Waiting on you · Question, Approval'), findsOneWidget);
    expect(find.text('Running'), findsOneWidget);
  });

  testWidgets('in German, and nothing when nothing is going on', (
    tester,
  ) async {
    await tester.pumpWidget(
      _card(
        const ProjectActivity(reasons: [AttentionReason.plan], working: false),
        locale: const Locale('de'),
      ),
    );
    expect(find.text('Wartet auf dich · Plan'), findsOneWidget);
    expect(find.text('Läuft'), findsNothing);

    await tester.pumpWidget(_card(null));
    expect(find.byKey(const Key('project-needs-input')), findsNothing);
    expect(find.byKey(const Key('project-working')), findsNothing);
  });
}
