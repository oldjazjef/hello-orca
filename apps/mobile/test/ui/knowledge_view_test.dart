import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/knowledge_view.dart';

import '../api/models/knowledge_models_test.dart' show entryJson;
import '../support/localized_app.dart';

const String _a = '11111111-1111-4111-8111-111111111111';
const String _b = '22222222-2222-4222-8222-222222222222';
const String _c = '44444444-4444-4444-8444-444444444444';

KnowledgeEntry entry(String id, String status, String title) =>
    KnowledgeEntry.fromJson({
      ...entryJson(id: id, status: status),
      'title': title,
    });

class FakeRepository implements KnowledgeRepository {
  FakeRepository(this.entries);

  List<KnowledgeEntry> entries;
  final List<({String query, KnowledgeKind? kind, KnowledgeStatus? status})>
  listCalls = [];
  final List<String> approved = [];
  final List<({String id, String reason})> rejected = [];
  final List<List<String>> bulk = [];
  Object? approveError;
  KnowledgeSettings? settingsValue;

  @override
  Future<KnowledgeListResponse> list({
    String query = '',
    KnowledgeKind? kind,
    KnowledgeStatus? status,
    int offset = 0,
  }) async {
    listCalls.add((query: query, kind: kind, status: status));
    final matches = [
      for (final entry in entries)
        if ((status == null || entry.status == status) &&
            (kind == null || entry.kind == kind))
          entry,
    ];
    return KnowledgeListResponse(entries: matches, total: matches.length);
  }

  @override
  Future<KnowledgeEntryDetail> detail(String entryId) async =>
      KnowledgeEntryDetail.fromJson({
        ...entryJson(id: entryId),
        'sources': [
          {
            'id': _a,
            'kind': 'job',
            'ref': 'Job #12',
            'url': null,
            'excerpt': 'Tiles up to zoom 10.',
          },
        ],
        'edgesOut': [
          {
            'edgeId': _a,
            'kind': 'depends_on',
            'entryId': _c,
            'title': 'Neighbour entry',
            'entryKind': 'rule',
            'entryStatus': 'approved',
          },
        ],
        'edgesIn': <Object?>[],
        'history': <Object?>[],
      });

  @override
  Future<void> approve(String entryId) async {
    final error = approveError;
    if (error != null) {
      throw error;
    }
    approved.add(entryId);
    entries = [
      for (final entry in entries)
        if (entry.id == entryId)
          KnowledgeEntry.fromJson({
            ...entryJson(id: entryId, status: 'approved'),
            'title': entry.title,
          })
        else
          entry,
    ];
  }

  @override
  Future<void> reject(String entryId, String reason) async {
    rejected.add((id: entryId, reason: reason));
    entries = [
      for (final entry in entries)
        if (entry.id != entryId) entry,
    ];
  }

  @override
  Future<BulkApproveResult> bulkApprove(List<String> ids) async {
    bulk.add(ids);
    entries = [
      for (final entry in entries)
        if (!ids.contains(entry.id)) entry,
    ];
    return BulkApproveResult(approved: ids.length, skipped: 0);
  }

  @override
  Future<int> reviewCount() async =>
      entries.where((entry) => entry.uncertain).length;

  @override
  Future<KnowledgeSettings> settings() async =>
      settingsValue ?? (throw const ApiHttpException(403, 'Forbidden'));
}

Widget app(
  FakeRepository repository, {
  bool readOnly = false,
  bool canAdmin = true,
}) => localizedApp(
  home: Scaffold(
    body: KnowledgeView(
      repository: repository,
      readOnly: readOnly,
      canAdmin: canAdmin,
      reviewCount: 2,
    ),
  ),
);

void main() {
  final entries = [
    entry(_a, 'proposed', 'Radar uses provider tiles'),
    entry(_b, 'approved', 'Cache for six hours'),
  ];

  testWidgets('lists entries and marks proposed ones as uncertain', (
    tester,
  ) async {
    await tester.pumpWidget(app(FakeRepository(entries)));
    await tester.pumpAndSettle();
    expect(find.text('Radar uses provider tiles'), findsOneWidget);
    expect(find.text('Cache for six hours'), findsOneWidget);
    expect(find.byKey(const Key('knowledge-uncertain')), findsOneWidget);
    expect(find.text('Review (2)'), findsOneWidget);
    // Outside the review there are no approve buttons.
    expect(find.byKey(const Key('knowledge-approve-$_a')), findsNothing);
  });

  testWidgets('a kind chip filters through the server', (tester) async {
    final repository = FakeRepository(entries);
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ChoiceChip, 'Rule'));
    await tester.pumpAndSettle();
    expect(repository.listCalls.last.kind, KnowledgeKind.rule);
    expect(find.text('Nothing matches your search.'), findsOneWidget);
  });

  testWidgets('search sends the query after a short pause', (tester) async {
    final repository = FakeRepository(entries);
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('knowledge-search')), 'radar');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repository.listCalls.last.query, 'radar');
  });

  testWidgets('the review segment shows only proposed entries and approves', (
    tester,
  ) async {
    final repository = FakeRepository(entries);
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review (2)'));
    await tester.pumpAndSettle();
    expect(repository.listCalls.last.status, KnowledgeStatus.proposed);
    expect(find.text('Cache for six hours'), findsNothing);
    await tester.tap(find.byKey(const Key('knowledge-approve-$_a')));
    await tester.pumpAndSettle();
    expect(repository.approved, [_a]);
    expect(find.text('Entry approved.'), findsOneWidget);
    expect(find.text('Nothing waits for a review.'), findsOneWidget);
  });

  testWidgets('rejecting asks for a reason first', (tester) async {
    final repository = FakeRepository(entries);
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review (2)'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-reject-$_a')));
    await tester.pumpAndSettle();
    // Without a reason the dialog stays open.
    await tester.tap(find.byKey(const Key('knowledge-reject-confirm')));
    await tester.pumpAndSettle();
    expect(repository.rejected, isEmpty);
    expect(find.text('Required.'), findsOneWidget);
    await tester.enterText(
      find.byKey(const Key('knowledge-reject-reason')),
      'Not true.',
    );
    await tester.tap(find.byKey(const Key('knowledge-reject-confirm')));
    await tester.pumpAndSettle();
    expect(repository.rejected, [(id: _a, reason: 'Not true.')]);
  });

  testWidgets('several selected entries are approved in one request', (
    tester,
  ) async {
    final repository = FakeRepository([
      entry(_a, 'proposed', 'First'),
      entry(_b, 'proposed', 'Second'),
    ]);
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review (2)'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-select-$_a')));
    await tester.tap(find.byKey(const Key('knowledge-select-$_b')));
    await tester.pump();
    expect(find.text('Approve 2 selected'), findsOneWidget);
    await tester.tap(find.byKey(const Key('knowledge-approve-selected')));
    await tester.pumpAndSettle();
    expect(repository.bulk.single.toSet(), {_a, _b});
    expect(find.text('2 approved, 0 skipped.'), findsOneWidget);
  });

  testWidgets('a project with remote work off has no review actions', (
    tester,
  ) async {
    await tester.pumpWidget(app(FakeRepository(entries), readOnly: true));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review (2)'));
    await tester.pumpAndSettle();
    expect(find.text('Radar uses provider tiles'), findsOneWidget);
    expect(find.byKey(const Key('knowledge-approve-$_a')), findsNothing);
    expect(find.byKey(const Key('knowledge-select-$_a')), findsNothing);
    expect(find.textContaining('Remote work is off'), findsOneWidget);
  });

  testWidgets('members cannot review when only owners and admins may', (
    tester,
  ) async {
    final repository = FakeRepository(entries)
      ..settingsValue = KnowledgeSettings.fromJson({
        'proactivity': 'ask',
        'trustedSources': <Object?>[],
        'reviewers': 'owner_admin',
        'shareWith': 'none',
        'shareProjectIds': <Object?>[],
        'reviewCountsAsWaiting': true,
        'lastScan': null,
      });
    await tester.pumpWidget(app(repository, canAdmin: false));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review (2)'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('knowledge-approve-$_a')), findsNothing);
    expect(find.textContaining('Only owners and admins'), findsOneWidget);
  });

  testWidgets('a 403 from the server is shown as a plain message', (
    tester,
  ) async {
    final repository = FakeRepository(entries)
      ..approveError = const ApiHttpException(403, 'Forbidden');
    await tester.pumpWidget(app(repository, canAdmin: false));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Review (2)'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-approve-$_a')));
    await tester.pumpAndSettle();
    expect(
      find.text('You are not allowed to review entries in this project.'),
      findsOneWidget,
    );
  });

  testWidgets('the detail shows sources and neighbours, and approves', (
    tester,
  ) async {
    tester.view
      ..physicalSize = const Size(800, 1800)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = FakeRepository(entries);
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Radar uses provider tiles'));
    await tester.pumpAndSettle();
    expect(find.text('Job #12'), findsOneWidget);
    expect(find.text('Tiles up to zoom 10.'), findsOneWidget);
    expect(find.text('Neighbour entry'), findsOneWidget);
    expect(find.text('depends on'), findsOneWidget);
    await tester.tap(find.byKey(const Key('knowledge-neighbour-$_c')));
    await tester.pumpAndSettle();
    // The neighbour opens as an entry of its own.
    expect(find.text('Knowledge entry'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-detail-approve')));
    await tester.pumpAndSettle();
    expect(repository.approved, [_a]);
  });
}
