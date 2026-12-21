import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/core/errors.dart';

import 'knowledge_models_test.dart' show entryJson;

const String _a = '11111111-1111-4111-8111-111111111111';
const String _b = '22222222-2222-4222-8222-222222222222';
const String _c = '33333333-3333-4333-8333-333333333333';
const String _at = '2026-12-01T10:00:00.000Z';

Map<String, Object?> runJson({String status = 'succeeded'}) => {
  'id': _b,
  'sourceId': _a,
  'trigger': 'schedule',
  'mode': 'sync',
  'status': status,
  'hostName': 'Laptop',
  'startedAt': _at,
  'finishedAt': null,
  'createdAt': _at,
  'seen': 10,
  'created': 1,
  'changed': 2,
  'unchanged': 7,
  'removed': 0,
  'truncated': true,
  'error': null,
  'extractionJobNumber': 7,
  'extractionSkipped': null,
};

Map<String, Object?> sourceJson({Object? schedule, Object? lastSync}) => {
  'id': _a,
  'projectId': _c,
  'connectorId': 'confluence',
  'connectorName': 'Confluence',
  'name': 'Space',
  'settings': {'baseUrl': 'https://x'},
  'secretKeys': ['apiToken'],
  'hostName': 'Laptop',
  'schedule': schedule,
  'enabled': true,
  'limits': {
    'maxDocumentsPerSync': 200,
    'maxExtractionJobsPerDay': 3,
    'maxCharsPerDay': 200000,
  },
  'counters': {
    'extractionJobsToday': 2,
    'charsToday': 1000,
    'documents': 42,
    'pendingExtraction': 5,
  },
  'lastSync': lastSync,
};

void main() {
  test('a source with counters, limits and last sync is read', () {
    final source = ConnectorSource.fromJson(
      sourceJson(
        schedule: {'kind': 'interval', 'minutes': 1440},
        lastSync: runJson(),
      ),
    );
    expect(source.connectorName, 'Confluence');
    expect(source.counters.documents, 42);
    expect(source.limits.maxExtractionJobsPerDay, 3);
    expect(source.schedule, isA<KnowledgeIntervalSchedule>());
    expect(source.lastSync?.truncated, isTrue);
    expect(source.lastSync?.extractionJobNumber, 7);
    expect(source.syncing, isFalse);
  });

  test('unknown values from a newer server are read safely', () {
    final run = KnowledgeSyncRun.fromJson({
      ...runJson(status: 'exploded'),
      'trigger': 'telepathy',
    });
    expect(run.status, SyncRunStatus.failed);
    expect(run.trigger, SyncTrigger.manual);
    expect(
      ConnectorSource.fromJson(
        sourceJson(schedule: {'kind': 'lunar', 'phase': 1}),
      ).schedule,
      isNull,
    );
    expect(
      ConnectorSource.fromJson(sourceJson(lastSync: runJson(status: 'running')))
          .syncing,
      isTrue,
    );
    expect(
      KnowledgeDocumentState.fromWire('???'),
      KnowledgeDocumentState.changed,
    );
    expect(
      () => ConnectorSource.fromJson({'id': 'no'}),
      throwsA(isA<ApiFormatException>()),
    );
  });

  test('documents and the maintenance are read', () {
    final detail = KnowledgeDocumentDetail.fromJson({
      'id': _a,
      'sourceId': _b,
      'sourceName': 'Space',
      'externalId': '10',
      'title': 'Page',
      'url': 'https://x/page',
      'mime': 'text/markdown',
      'changedAt': _at,
      'chars': 12,
      'state': 'new',
      'content': '# Page',
      'metadata': {
        'labels': ['a'],
        'links': [
          {'target': 'Other', 'url': 'https://x/other'},
        ],
        'extra': {'space': 'W'},
      },
      'extractedAt': null,
    });
    expect(detail.summary.ref, '$_b:10');
    expect(detail.labels, ['a']);
    expect(detail.links.single.url, 'https://x/other');
    expect(detail.extra['space'], 'W');
    final maintenance = KnowledgeMaintenance.fromJson({
      'enabled': true,
      'intervalDays': 7,
      'lastRunAt': _at,
      'lastJobId': null,
      'lastJobNumber': null,
      'flaggedCount': 2,
    });
    expect(maintenance.flaggedCount, 2);
    expect(maintenance.lastRunAt, isNotNull);
  });

  test('flagged entries, new source kinds and the flagged action parse', () {
    final entry = KnowledgeEntry.fromJson({
      ...entryJson(status: 'approved'),
      'flaggedReason': 'Page changed.',
      'flaggedAt': _at,
    });
    expect(entry.flagged, isTrue);
    expect(entry.flaggedReason, 'Page changed.');
    expect(
      KnowledgeEntry.fromJson(entryJson(status: 'approved')).flagged,
      isFalse,
    );
    expect(
      KnowledgeSourceKind.fromWire('document'),
      KnowledgeSourceKind.document,
    );
    expect(KnowledgeSourceKind.fromWire('board'), KnowledgeSourceKind.board);
    expect(
      KnowledgeSourceKind.fromWire('hologram'),
      KnowledgeSourceKind.manual,
    );
    expect(KnowledgeAction.fromWire('flagged'), KnowledgeAction.flagged);
  });

  test('knowledge cards of a board are read and moved', () {
    final data = BoardElementData.fromJson({
      'kind': 'knowledge',
      'x': 10,
      'y': 20,
      'w': 260,
      'h': 84,
      'entryId': _a,
      'entryKind': 'decision',
      'title': 'Cache',
    });
    expect(data, isA<BoardKnowledge>());
    final moved = data.moved(const Offset(5, 5)) as BoardKnowledge;
    expect(moved.rect.left, 15);
    expect(moved.entryKind, KnowledgeKind.decision);
    expect(moved.toJson()['entryId'], _a);
    expect(moved.toJson()['kind'], 'knowledge');
  });

  test('the realtime event knowledgeSourcesChanged is read', () {
    final event = ProjectServerMessage.fromJson({
      'type': 'knowledgeSourcesChanged',
      'projectId': _c,
      'sourceId': null,
    });
    expect(event, isA<KnowledgeSourcesChangedEvent>());
    expect((event as KnowledgeSourcesChangedEvent).sourceId, isNull);
  });
}
