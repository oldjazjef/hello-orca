import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/ui/knowledge_view.dart';

import '../api/models/knowledge_connectors_test.dart' show runJson, sourceJson;
import '../api/models/knowledge_models_test.dart' show entryJson;
import 'knowledge_view_test.dart' show FakeRepository, entry;
import '../support/localized_app.dart';

Widget sourcesApp(
  FakeRepository repository, {
  bool readOnly = false,
  bool canAdmin = true,
}) => localizedApp(
  home: Scaffold(
    body: KnowledgeView(
      repository: repository,
      readOnly: readOnly,
      canAdmin: canAdmin,
      reviewCount: 0,
    ),
  ),
);

FakeRepository repo() =>
    FakeRepository([
        entry('11111111-1111-4111-8111-111111111111', 'approved', 'Entry'),
      ])
      ..sourceList = [ConnectorSource.fromJson(sourceJson(lastSync: runJson()))]
      ..runList = [KnowledgeSyncRun.fromJson(runJson())];

Future<void> openSources(WidgetTester tester) async {
  await tester.tap(find.text('Sources'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('the sources segment shows state, counters and the maintenance', (
    tester,
  ) async {
    await tester.pumpWidget(sourcesApp(repo()));
    await tester.pumpAndSettle();
    await openSources(tester);
    expect(find.text('Space'), findsOneWidget);
    expect(find.text('Confluence'), findsOneWidget);
    expect(find.text('Synced'), findsOneWidget);
    expect(find.text('42 documents'), findsOneWidget);
    expect(find.text('Extractions today: 2 of 3'), findsOneWidget);
    expect(find.byKey(const Key('knowledge-maintenance')), findsOneWidget);
  });

  testWidgets('owners start a sync; members and read-only projects cannot', (
    tester,
  ) async {
    final repository = repo();
    await tester.pumpWidget(sourcesApp(repository));
    await tester.pumpAndSettle();
    await openSources(tester);
    await tester.tap(find.text('Sync now'));
    await tester.pumpAndSettle();
    expect(repository.synced, hasLength(1));
    expect(find.text('Sync started.'), findsOneWidget);

    await tester.pumpWidget(sourcesApp(repo(), canAdmin: false));
    await tester.pumpAndSettle();
    await openSources(tester);
    expect(find.text('Sync now'), findsNothing);
    expect(find.byKey(const Key('maintenance-run')), findsNothing);

    await tester.pumpWidget(sourcesApp(repo(), readOnly: true));
    await tester.pumpAndSettle();
    await openSources(tester);
    expect(find.text('Sync now'), findsNothing);
  });

  testWidgets('the maintenance can be switched, set and run', (tester) async {
    final repository = repo();
    await tester.pumpWidget(sourcesApp(repository));
    await tester.pumpAndSettle();
    await openSources(tester);
    await tester.tap(find.byKey(const Key('maintenance-enabled')));
    await tester.pumpAndSettle();
    expect(repository.maintenanceUpdates.last.enabled, isTrue);
    await tester.tap(find.byKey(const Key('maintenance-interval-14')));
    await tester.pumpAndSettle();
    expect(repository.maintenanceUpdates.last.intervalDays, 14);
    await tester.tap(find.byKey(const Key('maintenance-run')));
    await tester.pumpAndSettle();
    expect(repository.maintenanceRuns, 1);
    expect(find.text('Check started (job #9).'), findsOneWidget);
  });

  testWidgets('a source shows its runs and searchable documents', (
    tester,
  ) async {
    final repository = repo()
      ..documentList = [
        KnowledgeDocumentSummary.fromJson({
          'id': '44444444-4444-4444-8444-444444444444',
          'sourceId': '11111111-1111-4111-8111-111111111111',
          'sourceName': 'Space',
          'externalId': '1',
          'title': 'Offline concept',
          'changedAt': '2026-12-01T10:00:00.000Z',
          'chars': 500,
          'state': 'extracted',
        }),
        KnowledgeDocumentSummary.fromJson({
          'id': '55555555-5555-4555-8555-555555555555',
          'sourceId': '11111111-1111-4111-8111-111111111111',
          'sourceName': 'Space',
          'externalId': '2',
          'title': 'Release plan',
          'changedAt': '2026-12-01T10:00:00.000Z',
          'chars': 500,
          'state': 'new',
        }),
      ];
    await tester.pumpWidget(sourcesApp(repository));
    await tester.pumpAndSettle();
    await openSources(tester);
    await tester.tap(find.text('Space'));
    await tester.pumpAndSettle();
    expect(find.text('Runs'), findsOneWidget);
    expect(find.textContaining('Schedule'), findsWidgets);
    await tester.scrollUntilVisible(
      find.text('Release plan'),
      300,
      scrollable: find.byType(Scrollable).last,
    );
    expect(find.text('Offline concept'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('documents-search')), 'plan');
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    expect(repository.documentQueries.last, 'plan');
    expect(find.text('Offline concept'), findsNothing);
    expect(find.text('Release plan'), findsOneWidget);
  });

  testWidgets('flagged entries show the badge and the reason in the list', (
    tester,
  ) async {
    final flagged = KnowledgeEntryFlag.make();
    await tester.pumpWidget(sourcesApp(FakeRepository([flagged])));
    await tester.pumpAndSettle();
    expect(find.text('Probably outdated'), findsOneWidget);
    expect(find.text('The page changed.'), findsOneWidget);
  });
}

class KnowledgeEntryFlag {
  static KnowledgeEntry make() => KnowledgeEntry.fromJson({
    ...entryJson(status: 'approved'),
    'flaggedReason': 'The page changed.',
    'flaggedAt': '2026-12-01T10:00:00.000Z',
  });
}
