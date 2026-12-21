import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/notifications/attention_diff.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';
import 'package:orca_mobile/src/settings/validators.dart';

const String _a = '11111111-1111-4111-8111-111111111111';
const String _b = '22222222-2222-4222-8222-222222222222';
const String _project = '33333333-3333-4333-8333-333333333333';
const String _time = '2026-12-01T10:00:00.000Z';

Map<String, Object?> entryJson({
  String id = _a,
  String status = 'proposed',
  String kind = 'decision',
}) => {
  'id': id,
  'baseId': _project,
  'scope': 'project',
  'projectId': _project,
  'workspaceId': _project,
  'kind': kind,
  'status': status,
  'title': 'Cache for six hours',
  'body': 'Why: **hikers**.',
  'tags': ['offline'],
  'confidence': 0.6,
  'confidentiality': 'normal',
  'validFrom': null,
  'validUntil': null,
  'supersededBy': null,
  'createdBy': {
    'kind': 'agent',
    'userId': null,
    'jobId': _b,
    'name': 'Agent (job #12)',
  },
  'createdAt': _time,
  'updatedAt': _time,
  'sourceCount': 1,
  'rank': null,
};

void main() {
  test('an entry reads kind, status, confidence and the uncertain mark', () {
    final entry = KnowledgeEntry.fromJson(entryJson());
    expect(entry.kind, KnowledgeKind.decision);
    expect(entry.status, KnowledgeStatus.proposed);
    expect(entry.uncertain, isTrue);
    expect(entry.confidence, 0.6);
    expect(entry.createdBy.name, 'Agent (job #12)');
    expect(entry.projectId, _project);
    expect(
      KnowledgeEntry.fromJson(entryJson(status: 'approved')).uncertain,
      isFalse,
    );
  });

  test('values from a newer server do not break the list', () {
    final entry = KnowledgeEntry.fromJson(
      entryJson(status: 'archived', kind: 'story'),
    );
    expect(entry.kind, KnowledgeKind.concept);
    expect(entry.status, KnowledgeStatus.outdated);
  });

  test('a list without the expected shape is a format error', () {
    expect(
      () => KnowledgeListResponse.fromJson({'entries': 'x', 'total': 1}),
      throwsA(isA<ApiFormatException>()),
    );
    final list = KnowledgeListResponse.fromJson({
      'entries': [entryJson()],
      'total': 31,
      'limit': 30,
      'offset': 0,
    });
    expect(list.entries, hasLength(1));
    expect(list.total, 31);
  });

  test('a detail has sources, relations in both directions and history', () {
    final detail = KnowledgeEntryDetail.fromJson({
      ...entryJson(),
      'sources': [
        {
          'id': _a,
          'kind': 'repo_file',
          'ref': 'lib/a.dart:3',
          'url': null,
          'excerpt': 'x',
        },
      ],
      'edgesOut': [
        {
          'edgeId': _a,
          'kind': 'depends_on',
          'entryId': _b,
          'title': 'Other',
          'entryKind': 'rule',
          'entryStatus': 'approved',
        },
      ],
      'edgesIn': <Object?>[],
      'history': [
        {
          'id': _a,
          'at': _time,
          'actor': {'kind': 'user', 'userId': _a, 'jobId': null, 'name': 'Eme'},
          'action': 'approved',
          'note': null,
          'snapshot': null,
        },
      ],
    });
    expect(detail.sources.single.kind, KnowledgeSourceKind.repoFile);
    expect(detail.edgesOut.single.kind, KnowledgeEdgeKind.dependsOn);
    expect(detail.edgesOut.single.entryKind, KnowledgeKind.rule);
    expect(detail.edgesIn, isEmpty);
    expect(detail.history.single.action, KnowledgeAction.approved);
    expect(detail.entry.id, _a);
  });

  test('settings round-trip and keep the wire names', () {
    final settings = KnowledgeSettings.fromJson({
      'proactivity': 'hints',
      'trustedSources': ['repo_file', 'chat_message'],
      'reviewers': 'members',
      'shareWith': 'selected',
      'shareProjectIds': [_a],
      'reviewCountsAsWaiting': false,
      'lastScan': {'jobId': _a, 'jobNumber': 7, 'at': _time},
    });
    expect(settings.proactivity, KnowledgeProactivity.hints);
    expect(settings.lastScan?.jobNumber, 7);
    expect(settings.toJson(), {
      'proactivity': 'hints',
      'trustedSources': ['chat_message', 'repo_file'],
      'reviewers': 'members',
      'shareWith': 'selected',
      'shareProjectIds': [_a],
      'reviewCountsAsWaiting': false,
      'maxHints': 3,
    });
    // Without "selected" no project IDs go to the server.
    expect(
      settings
          .copyWith(shareWith: KnowledgeShareWith.all)
          .toJson()['shareProjectIds'],
      isEmpty,
    );
  });

  test('the realtime event knowledgeChanged is read', () {
    final event = ProjectServerMessage.fromJson({
      'type': 'knowledgeChanged',
      'projectId': _project,
    });
    expect(event, isA<KnowledgeChangedEvent>());
    expect((event as KnowledgeChangedEvent).projectId, _project);
  });

  group('chat activity with knowledgeReview', () {
    test('adds the reason to the main chat of the project', () {
      final activity = parseChatActivity({
        'activity': [
          {
            'projectId': _project,
            'chatId': null,
            'reasons': ['question'],
            'working': true,
          },
        ],
        'knowledgeReview': [
          {'projectId': _project, 'count': 3},
        ],
      });
      expect(activity, hasLength(1));
      expect(activity.single.reasons, {
        AttentionReason.question,
        AttentionReason.knowledge,
      });
      expect(activity.single.working, isTrue);
    });

    test('a project with nothing else gets an entry of its own', () {
      final activity = parseChatActivity({
        'activity': <Object?>[],
        'knowledgeReview': [
          {'projectId': _project, 'count': 1},
        ],
      });
      expect(activity.single.projectId, _project);
      expect(activity.single.reasons, {AttentionReason.knowledge});
      final byProject = projectActivities(activity);
      expect(byProject[_project]!.needsInput, isTrue);
    });

    test('older servers without the field still parse', () {
      expect(parseChatActivity({'activity': <Object?>[]}), isEmpty);
    });

    test('a new knowledge review is notified once', () {
      final now = parseChatActivity({
        'activity': <Object?>[],
        'knowledgeReview': [
          {'projectId': _project, 'count': 2},
        ],
      });
      const settings = NotificationSettings(
        enabled: true,
        events: NotificationSettings.defaultEvents,
      );
      expect(
        diffActivity(
          before: const {},
          now: now,
          settings: settings,
        ).map((notice) => notice.event),
        [NotifyEvent.knowledge],
      );
      expect(
        diffActivity(before: snapshotOf(now), now: now, settings: settings),
        isEmpty,
      );
    });
  });

  test('titles and reasons follow the server limits', () {
    expect(checkKnowledgeTitle(' '), FieldProblem.required);
    expect(checkKnowledgeTitle('a' * 201), FieldProblem.tooLong);
    expect(checkKnowledgeTitle('a' * 200), isNull);
    expect(checkOptionalKnowledgeTitle(''), isNull);
    expect(checkOptionalKnowledgeTitle('a' * 201), FieldProblem.tooLong);
    expect(checkKnowledgeReason(''), FieldProblem.required);
    expect(checkKnowledgeReason('a' * 1001), FieldProblem.tooLong);
    expect(checkKnowledgeReason('wrong'), isNull);
  });
}
