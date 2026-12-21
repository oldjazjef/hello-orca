import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/knowledge_health.dart';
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
    KnowledgeScopeFilter scope = KnowledgeScopeFilter.all,
    int offset = 0,
  }) async {
    if (scope == KnowledgeScopeFilter.own) {
      // The check for an empty base (starter button), not a list the person asked for.
      return KnowledgeListResponse(entries: entries, total: entries.length);
    }
    listCalls.add((query: query, kind: kind, status: status));
    final matches = [
      for (final entry in entries)
        if ((status == null || entry.status == status) &&
            (kind == null || entry.kind == kind))
          entry,
    ];
    return KnowledgeListResponse(entries: matches, total: matches.length);
  }

  KnowledgeGraph? graphValue;
  KnowledgeCoverage? coverageValue;
  KnowledgeTrace? traceValue;
  List<KnowledgeStarterSuggestion> suggestions = const [];
  final List<List<String>> starterCalls = [];
  int briefingCalls = 0;

  @override
  String? get asOf => pastDay;

  /// Set on the copy that [at] returns.
  String? pastDay;
  final List<String> pastDays = [];
  KnowledgeHealth? healthValue;

  @override
  KnowledgeRepository at(String day) {
    pastDays.add(day);
    return FakeRepository(entries.take(1).toList())
      ..pastDay = day
      ..graphValue = graphValue;
  }

  @override
  Future<KnowledgeHealth> health() async =>
      healthValue ??
      const KnowledgeHealth(
        score: null,
        counts: {},
        components: [],
        history: [],
      );

  @override
  Future<Uint8List> exportZip() async => Uint8List(0);

  @override
  Future<KnowledgeGraph> graph() async =>
      graphValue ?? (throw StateError('no graph'));

  @override
  Future<KnowledgeCoverage> coverage() async =>
      coverageValue ?? const KnowledgeCoverage(items: []);

  @override
  Future<KnowledgeTrace> trace(String entryId) async =>
      traceValue ?? KnowledgeTrace(entryId: entryId, stages: const []);

  @override
  Future<KnowledgeBriefingJob> briefing() async {
    briefingCalls++;
    return const KnowledgeBriefingJob(jobId: _a, jobNumber: 7);
  }

  @override
  Future<List<KnowledgeStarterSuggestion>> starterSuggestions() async =>
      suggestions;

  @override
  Future<KnowledgeStarterResult> applyStarter(List<String> entryIds) async {
    starterCalls.add(entryIds);
    return KnowledgeStarterResult(created: entryIds.length, skipped: 0);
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

  List<ConnectorSource> sourceList = const [];
  final List<String> synced = [];
  List<KnowledgeSyncRun> runList = const [];
  List<KnowledgeDocumentSummary> documentList = const [];
  final List<String> documentQueries = [];
  KnowledgeDocumentDetail? documentValue;
  KnowledgeMaintenance maintenanceValue = const KnowledgeMaintenance(
    enabled: false,
    intervalDays: 7,
    flaggedCount: 0,
  );
  final List<({bool? enabled, int? intervalDays})> maintenanceUpdates = [];
  int maintenanceRuns = 0;

  @override
  Future<List<ConnectorSource>> sources() async => sourceList;

  @override
  Future<void> syncSource(String sourceId) async => synced.add(sourceId);

  @override
  Future<List<KnowledgeSyncRun>> sourceRuns(String sourceId) async => runList;

  @override
  Future<KnowledgeDocumentListResponse> documents({
    String? sourceId,
    String query = '',
    int offset = 0,
  }) async {
    documentQueries.add(query);
    final matches = [
      for (final document in documentList)
        if (query.isEmpty ||
            document.title.toLowerCase().contains(query.toLowerCase()))
          document,
    ];
    return KnowledgeDocumentListResponse(
      documents: matches,
      total: matches.length,
    );
  }

  @override
  Future<KnowledgeDocumentDetail> document(String documentId) async =>
      documentValue ?? (throw StateError('no document'));

  @override
  Future<KnowledgeMaintenance> maintenance() async => maintenanceValue;

  @override
  Future<KnowledgeMaintenance> updateMaintenance({
    bool? enabled,
    int? intervalDays,
  }) async {
    maintenanceUpdates.add((enabled: enabled, intervalDays: intervalDays));
    maintenanceValue = KnowledgeMaintenance(
      enabled: enabled ?? maintenanceValue.enabled,
      intervalDays: intervalDays ?? maintenanceValue.intervalDays,
      flaggedCount: maintenanceValue.flaggedCount,
      lastRunAt: maintenanceValue.lastRunAt,
    );
    return maintenanceValue;
  }

  @override
  Future<KnowledgeMaintenanceRun> runMaintenance() async {
    maintenanceRuns++;
    return const KnowledgeMaintenanceRun(jobNumber: 9, candidates: 3);
  }
}

Widget app(
  FakeRepository repository, {
  bool readOnly = false,
  bool canAdmin = true,
  VoidCallback? onOpenChat,
}) => localizedApp(
  home: Scaffold(
    body: KnowledgeView(
      repository: repository,
      readOnly: readOnly,
      canAdmin: canAdmin,
      reviewCount: 2,
      onOpenChat: onOpenChat,
    ),
  ),
);

KnowledgeGraph sampleGraph() => KnowledgeGraph.fromJson({
  'nodes': [
    for (final (id, kind, title) in [
      (_a, 'requirement', 'Alerts need the offline cache'),
      (_b, 'decision', 'Cache for six hours'),
      (_c, 'rule', 'No night alerts'),
    ])
      {
        'id': id,
        'kind': kind,
        'status': 'approved',
        'title': title,
        'scope': 'project',
        'projectId': null,
        'degree': 1,
        'createdAt': '2026-12-01T10:00:00.000Z',
        'updatedAt': '2026-12-01T10:00:00.000Z',
        'stale': id == _b,
        'clusterId': 0,
      },
  ],
  'edges': <Object?>[],
  'metrics': {
    'nodeCount': 3,
    'edgeCount': 1,
    'density': 0.25,
    'clusters': [
      {'id': 0, 'size': 2, 'label': 'offline', 'density': 0.5},
      {'id': 1, 'size': 1, 'label': '', 'density': 0},
    ],
    'gaps': [
      {'entryId': _a, 'reason': 'requirement_not_implemented'},
    ],
    'contradictions': [
      {'edgeId': _a, 'fromId': _c, 'toId': _b},
    ],
    'stale': [
      {'entryId': _b, 'days': 130},
    ],
    'bridges': <Object?>[],
  },
  'truncated': false,
  'total': 3,
  'range': null,
  'projects': <Object?>[],
});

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

  testWidgets('metrics: density bars and lists that open their entry', (
    tester,
  ) async {
    tester.view
      ..physicalSize = const Size(800, 2400)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = FakeRepository(entries)..graphValue = sampleGraph();
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Metrics'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('metrics-density')), findsOneWidget);
    expect(find.text('25 %'), findsOneWidget);
    expect(find.text('3 entries · 1 relations'), findsOneWidget);
    // One bar per cluster; a cluster without a label is "Unnamed".
    expect(find.text('offline'), findsOneWidget);
    expect(find.text('Unnamed'), findsOneWidget);
    expect(find.text('Requirement that nothing implements'), findsOneWidget);
    expect(find.text('contradicts “Cache for six hours”'), findsOneWidget);
    expect(find.text('not confirmed for 130 days'), findsOneWidget);
    // The list of bridges is empty.
    expect(find.text('None.'), findsOneWidget);

    await tester.tap(find.byKey(const Key('metrics-gap-$_a')));
    await tester.pumpAndSettle();
    expect(find.text('Knowledge entry'), findsOneWidget);
  });

  testWidgets('metrics: an empty graph says so; an error can be retried', (
    tester,
  ) async {
    final repository = FakeRepository(entries);
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Metrics'));
    await tester.pumpAndSettle();
    expect(find.text('The metrics could not be loaded.'), findsOneWidget);
    repository.graphValue = KnowledgeGraph.fromJson({
      'nodes': <Object?>[],
      'edges': <Object?>[],
      'metrics': {
        'nodeCount': 0,
        'edgeCount': 0,
        'density': 0,
        'clusters': <Object?>[],
        'gaps': <Object?>[],
        'contradictions': <Object?>[],
        'stale': <Object?>[],
        'bridges': <Object?>[],
      },
    });
    await tester.tap(find.text('Reload'));
    await tester.pumpAndSettle();
    expect(find.textContaining('nothing to measure'), findsOneWidget);
  });

  testWidgets('coverage lists requirements with their state', (tester) async {
    final repository = FakeRepository(entries)
      ..coverageValue = KnowledgeCoverage.fromJson({
        'items': [
          for (final (id, state, tests) in [(_a, 'open', 0), (_b, 'tested', 3)])
            {
              'entryId': id,
              'title': 'Requirement $state',
              'status': 'approved',
              'state': state,
              'jobs': 2,
              'pullRequests': 1,
              'tests': tests,
            },
        ],
      });
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Coverage'));
    await tester.pumpAndSettle();
    expect(find.text('1 open · 0 implemented · 1 tested'), findsOneWidget);
    expect(find.text('Requirement open'), findsOneWidget);
    expect(find.text('Open'), findsOneWidget);
    expect(find.text('Tested'), findsOneWidget);
    expect(find.text('Jobs 2 · Pull requests 1 · Tests 3'), findsOneWidget);
  });

  testWidgets('the detail shows the trace chain by stage', (tester) async {
    tester.view
      ..physicalSize = const Size(800, 3000)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = FakeRepository(entries)
      ..traceValue = KnowledgeTrace.fromJson({
        'entryId': _a,
        'stages': [
          {
            'stage': 'decision',
            'items': [
              {
                'stage': 'decision',
                'entryId': _b,
                'label': 'Cache for six hours',
                'ref': null,
                'url': null,
                'sourceKind': null,
              },
            ],
          },
          {
            'stage': 'pull_request',
            'items': [
              {
                'stage': 'pull_request',
                'entryId': _a,
                'label': 'Cache forecasts',
                'ref': '#42',
                'url': null,
                'sourceKind': 'pull_request',
              },
            ],
          },
        ],
      });
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Radar uses provider tiles'));
    await tester.pumpAndSettle();
    expect(find.text('Traceability'), findsOneWidget);
    expect(find.byKey(const Key('trace-stage-decision')), findsOneWidget);
    expect(find.textContaining('Cache forecasts'), findsOneWidget);
    expect(find.text('#42', findRichText: true), findsNothing);
    // Stages without items say so: requirement, plans, jobs and tests.
    expect(find.text('nothing yet'), findsNWidgets(4));
    await tester.tap(find.text('Cache for six hours').last);
    await tester.pumpAndSettle();
    expect(find.text('Knowledge entry'), findsOneWidget);
  });

  testWidgets('the briefing starts a job and opens the chat', (tester) async {
    final repository = FakeRepository(entries);
    var opened = 0;
    await tester.pumpWidget(app(repository, onOpenChat: () => opened++));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-briefing')));
    await tester.pumpAndSettle();
    expect(repository.briefingCalls, 1);
    expect(opened, 1);
    expect(find.textContaining('job #7'), findsOneWidget);
  });

  testWidgets('no briefing in a read-only project', (tester) async {
    await tester.pumpWidget(app(FakeRepository(entries), readOnly: true));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('knowledge-briefing')), findsNothing);
  });

  testWidgets('the starter is offered to managers of an empty project', (
    tester,
  ) async {
    tester.view
      ..physicalSize = const Size(800, 1800)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final repository = FakeRepository(const [])
      ..suggestions = [
        for (final (id, title) in [(_a, 'Brand voice'), (_b, 'Dark mode')])
          KnowledgeStarterSuggestion.fromJson({
            'entryId': id,
            'kind': 'rule',
            'title': title,
            'body': 'Text of $title.',
            'tags': <String>[],
            'scope': 'workspace',
            'origin': 'Workspace',
            'score': 0.8,
          }),
      ];
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-starter')));
    await tester.pumpAndSettle();
    expect(find.text('Brand voice'), findsOneWidget);
    // Nothing is chosen until the person chooses.
    expect(
      tester
          .widget<FilledButton>(find.byKey(const Key('starter-add')))
          .onPressed,
      isNull,
    );
    await tester.tap(find.byKey(const Key('starter-select-$_b')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('starter-add')));
    await tester.pumpAndSettle();
    expect(repository.starterCalls, [
      [_b],
    ]);
    expect(find.textContaining('1 entries added'), findsOneWidget);
  });

  testWidgets('no starter for members or for a project with knowledge', (
    tester,
  ) async {
    await tester.pumpWidget(
      KeyedSubtree(
        key: const ValueKey('members'),
        child: app(FakeRepository(const []), canAdmin: false),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('knowledge-starter')), findsNothing);
    await tester.pumpWidget(
      KeyedSubtree(
        key: const ValueKey('filled'),
        child: app(FakeRepository(entries)),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('knowledge-starter')), findsNothing);
  });

  testWidgets('a past day is read only, has a banner and can be left', (
    tester,
  ) async {
    final repository = FakeRepository(entries);
    var reset = 0;
    Widget past(String? day) => localizedApp(
      home: Scaffold(
        body: KnowledgeView(
          repository: repository,
          asOf: day,
          onResetAsOf: () => reset++,
          readOnly: false,
          canAdmin: true,
          reviewCount: 1,
        ),
      ),
    );
    await tester.pumpWidget(past(null));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('knowledge-asof-banner')), findsNothing);
    expect(find.byKey(const Key('knowledge-briefing')), findsOneWidget);

    await tester.pumpWidget(past('2026-12-01'));
    await tester.pumpAndSettle();
    expect(repository.pastDays, ['2026-12-01']);
    expect(find.text('As of 12/1/2026'), findsOneWidget);
    expect(find.byKey(const Key('knowledge-briefing')), findsNothing);
    expect(find.byKey(const Key('knowledge-segment-review')), findsNothing);
    expect(find.byKey(const Key('knowledge-segment-sources')), findsNothing);
    // The list comes from the past.
    expect(find.text('Cache for six hours'), findsNothing);

    await tester.tap(find.byKey(const Key('knowledge-asof-reset')));
    expect(reset, 1);
  });

  testWidgets('the metrics show the health score and its parts', (
    tester,
  ) async {
    final repository = FakeRepository(entries)
      ..graphValue = KnowledgeGraph.fromJson({
        'nodes': <Object?>[],
        'edges': <Object?>[],
        'metrics': {
          'nodeCount': 0,
          'edgeCount': 0,
          'density': 0,
          'clusters': <Object?>[],
          'gaps': <Object?>[],
          'contradictions': <Object?>[],
          'stale': <Object?>[],
          'bridges': <Object?>[],
        },
        'truncated': false,
        'total': 0,
        'range': null,
        'projects': <Object?>[],
      })
      ..healthValue = KnowledgeHealth.fromJson({
        'score': 72,
        'counts': {'entries': 4},
        'components': [
          {'name': 'review', 'weight': 25, 'value': 0.5},
          {'name': 'coverage', 'weight': 10, 'value': null},
          {'name': 'from_the_future', 'weight': 1, 'value': 1},
        ],
        'history': [
          {'day': '2026-12-01', 'score': 60},
          {'day': '2026-12-02', 'score': 72},
        ],
      });
    await tester.pumpWidget(app(repository));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('knowledge-segment-metrics')));
    await tester.pumpAndSettle();
    expect(find.text('72'), findsOneWidget);
    expect(find.text('Needs care'), findsOneWidget);
    expect(find.text('50 %'), findsOneWidget);
    expect(find.text('Does not count'), findsOneWidget);
    expect(find.byKey(const Key('health-history')), findsOneWidget);
  });
}
