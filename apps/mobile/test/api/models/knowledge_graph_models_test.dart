import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

const String _a = '11111111-1111-4111-8111-111111111111';
const String _b = '22222222-2222-4222-8222-222222222222';
const String _c = '44444444-4444-4444-8444-444444444444';
const String _edge = '55555555-5555-4555-8555-555555555555';
const String _time = '2026-12-01T10:00:00.000Z';

Map<String, Object?> nodeJson(String id, {String kind = 'rule'}) => {
  'id': id,
  'kind': kind,
  'status': 'approved',
  'title': 'Entry $kind',
  'scope': 'project',
  'projectId': projectId,
  'degree': 1,
  'createdAt': _time,
  'updatedAt': _time,
  'stale': false,
  'clusterId': 0,
};

Map<String, Object?> hintJson({
  String mode = 'ask',
  String stage = 'request',
  String status = 'pending',
}) => {
  'id': _c,
  'mode': mode,
  'stage': stage,
  'status': status,
  'entries': [
    {
      'entryId': _a,
      'kind': 'rule',
      'title': 'Warnings combine colour with an icon',
      'snippet': 'Never rely on colour alone.',
      'scope': 'workspace',
      'projectId': null,
      'origin': 'Workspace',
    },
  ],
  'appliedEntryIds': <String>[],
  'answeredBy': null,
};

void main() {
  test('the graph metrics are read, unknown enum values fall back', () {
    final graph = KnowledgeGraph.fromJson({
      'nodes': [nodeJson(_a), nodeJson(_b, kind: 'requirement')],
      'edges': [
        {'id': _edge, 'from': _a, 'to': _b, 'kind': 'a_new_kind'},
      ],
      'metrics': {
        'nodeCount': 2,
        'edgeCount': 1,
        'density': 1,
        'clusters': [
          {'id': 0, 'size': 2, 'label': '', 'density': 1},
        ],
        'gaps': [
          {'entryId': _b, 'reason': 'something_new'},
        ],
        'contradictions': [
          {'edgeId': _edge, 'fromId': _a, 'toId': _b},
        ],
        'stale': [
          {'entryId': _a, 'days': 130},
        ],
        'bridges': [
          {
            'entryId': _a,
            'projectIds': [projectId],
            'reason': 'concept_in_projects',
          },
        ],
      },
      'truncated': true,
      'total': 5,
      'range': null,
      'projects': [
        {'id': projectId, 'name': 'Weather App'},
      ],
    });
    expect(graph.nodes.length, 2);
    expect(graph.edges.single.kind, KnowledgeEdgeKind.similarTo);
    expect(graph.metrics.density, 1);
    expect(graph.metrics.clusters.single.label, isEmpty);
    expect(
      graph.metrics.gaps.single.reason,
      KnowledgeGapReason.conceptWithoutRuleOrFact,
    );
    expect(graph.metrics.stale.single.days, 130);
    expect(graph.metrics.contradictions.single.toId, _b);
    expect(graph.projects[projectId], 'Weather App');
    expect(graph.truncated, isTrue);
    expect(graph.nodeById(_b)?.kind, KnowledgeKind.requirement);
    expect(graph.nodeById(_c), isNull);
  });

  test('a graph without the metrics is a format error', () {
    expect(
      () =>
          KnowledgeGraph.fromJson({'nodes': <Object?>[], 'edges': <Object?>[]}),
      throwsA(isA<ApiFormatException>()),
    );
  });

  test('the trace groups items by stage and tells entries from sources', () {
    final trace = KnowledgeTrace.fromJson({
      'entryId': _a,
      'stages': [
        {
          'stage': 'requirement',
          'items': [
            {
              'stage': 'requirement',
              'entryId': _a,
              'label': 'Alerts',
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
              'label': 'Open alerts',
              'ref': '#43',
              'url': 'https://example.org/pull/43',
              'sourceKind': 'pull_request',
            },
          ],
        },
        {'stage': 'from_the_future', 'items': <Object?>[]},
      ],
    });
    expect(
      trace.itemsOf(KnowledgeTraceStage.requirement).single.isEntry,
      isTrue,
    );
    final pr = trace.itemsOf(KnowledgeTraceStage.pullRequest).single;
    expect(pr.isEntry, isFalse);
    expect(pr.ref, '#43');
    expect(pr.sourceKind, KnowledgeSourceKind.pullRequest);
    expect(trace.itemsOf(KnowledgeTraceStage.test), isEmpty);
  });

  test('coverage counts the states', () {
    final coverage = KnowledgeCoverage.fromJson({
      'items': [
        for (final (id, state) in [
          (_a, 'open'),
          (_b, 'tested'),
          (_c, 'a_new_state'),
        ])
          {
            'entryId': id,
            'title': 'Requirement',
            'status': 'approved',
            'state': state,
            'jobs': 1,
            'pullRequests': 2,
            'tests': 0,
          },
      ],
      'counts': {'open': 2, 'implemented': 0, 'tested': 1},
    });
    expect(coverage.count(KnowledgeCoverageState.open), 2);
    expect(coverage.count(KnowledgeCoverageState.tested), 1);
    expect(coverage.items.first.pullRequests, 2);
  });

  test('a hint is read and unknown values stay harmless', () {
    final hint = KnowledgeHint.fromJson(hintJson());
    expect(hint.canAnswer, isTrue);
    expect(hint.entries.single.scope, KnowledgeScope.workspace);
    expect(hint.entries.single.origin, 'Workspace');

    final unknown = KnowledgeHint.fromJson(
      hintJson(mode: 'later', stage: 'review', status: 'maybe'),
    );
    expect(unknown.mode, KnowledgeHintMode.hints);
    expect(unknown.stage, KnowledgeHintStage.request);
    expect(unknown.status, KnowledgeHintStatus.info);
    expect(unknown.canAnswer, isFalse);

    // An `ask` card that was answered cannot be answered again.
    expect(
      KnowledgeHint.fromJson(hintJson(status: 'applied')).canAnswer,
      isFalse,
    );
  });

  test('a message carries its hint; a card that cannot be read falls away', () {
    final message = ChatMessage.fromJson(
      messageJson(kind: 'system', knowledgeHint: hintJson()),
    );
    expect(message.knowledgeHint?.id, _c);
    expect(ChatMessage.fromJson(messageJson()).knowledgeHint, isNull);
    final broken = ChatMessage.fromJson(
      messageJson(kind: 'system', knowledgeHint: {'id': 'nope'}),
    );
    expect(broken.knowledgeHint, isNull);
    expect(broken.body, isNotEmpty);
  });

  test('starter suggestions, results and the briefing job are read', () {
    final suggestion = KnowledgeStarterSuggestion.fromJson({
      'entryId': _a,
      'kind': 'rule',
      'title': 'Brand voice',
      'body': 'Short.',
      'tags': ['brand'],
      'scope': 'workspace',
      'origin': 'Workspace',
      'score': 0.8,
    });
    expect(suggestion.score, 0.8);
    expect(suggestion.tags, ['brand']);
    expect(
      KnowledgeStarterResult.fromJson({'created': 2, 'skipped': 1}).created,
      2,
    );
    expect(
      KnowledgeBriefingJob.fromJson({'jobId': _a, 'jobNumber': 12}).jobNumber,
      12,
    );
  });

  test('settings get maxHints and suppressedEntryIds, with defaults', () {
    final base = {
      'proactivity': 'ask',
      'trustedSources': ['pull_request', 'test'],
      'reviewers': 'owner_admin',
      'shareWith': 'none',
      'shareProjectIds': <String>[],
      'reviewCountsAsWaiting': true,
      'lastScan': null,
    };
    final old = KnowledgeSettings.fromJson(base);
    expect(old.maxHints, defaultKnowledgeMaxHints);
    expect(old.suppressedEntryIds, isEmpty);
    expect(old.trustedSources, {
      KnowledgeSourceKind.pullRequest,
      KnowledgeSourceKind.test,
    });
    final settings = KnowledgeSettings.fromJson({
      ...base,
      'maxHints': 5,
      'suppressedEntryIds': [_a],
    });
    expect(settings.maxHints, 5);
    expect(settings.suppressedEntryIds, [_a]);
    expect(settings.copyWith(maxHints: 2).toJson()['maxHints'], 2);
    // The form does not send the suppressed entries along.
    expect(settings.toJson().containsKey('suppressedEntryIds'), isFalse);
  });
}
