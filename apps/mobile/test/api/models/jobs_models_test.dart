import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('Job.fromJson', () {
    test('liest einen Job mit Status und Repository-Aliassen', () {
      final job = Job.fromJson(jobJson());
      expect(job.number, 142);
      expect(job.status, JobStatus.running);
      expect(job.status.isActive, isTrue);
      expect(job.repositoryAliases, ['backend', 'web']);
      expect(job.hostName, 'laptop');
    });

    test('kennt alle Status und markiert nur offene als aktiv', () {
      expect(
        JobStatus.values.where((status) => status.isActive).map((s) => s.wire),
        ['queued', 'assigned', 'running', 'waiting_for_input'],
      );
      expect(JobStatus.fromWire('succeeded').isActive, isFalse);
    });

    test('lehnt unbekannte Status ab', () {
      expect(
        () => Job.fromJson(jobJson(status: 'schlafend')),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lehnt eine Nummer als Text ab', () {
      final json = jobJson()..['number'] = '142';
      expect(() => Job.fromJson(json), throwsA(isA<ApiFormatException>()));
    });

    test('lehnt ein Repository-Alias mit Zahl ab', () {
      final json = jobJson()..['repositoryAliases'] = [42];
      expect(() => Job.fromJson(json), throwsA(isA<ApiFormatException>()));
    });
  });

  group('JobDetail.fromJson', () {
    test('liest Repositories, Change Set und Job', () {
      final detail = JobDetail.fromJson(jobDetailJson());
      expect(detail.job.number, 142);
      expect(detail.repositories.single.prNumber, 7);
      expect(detail.repositories.single.prState, PullRequestState.open);
      expect(detail.changeSet?.canApprove, isTrue);
      expect(detail.changeSet?.status, ChangeSetStatus.open);
    });

    test('erlaubt fehlenden Change Set (null)', () {
      final json = jobDetailJson()..['changeSet'] = null;
      expect(JobDetail.fromJson(json).changeSet, isNull);
    });

    test('lehnt einen ungültigen Change-Set-Status ab', () {
      final json = jobDetailJson()
        ..['changeSet'] = changeSetJson(status: 'fertig');
      expect(
        () => JobDetail.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lehnt ein Repository mit negativer Commit-Zahl ab', () {
      final json = jobDetailJson();
      final repositories = json['repositories']! as List<Object?>;
      final repository = Map<String, Object?>.of(
        repositories.first! as Map<String, Object?>,
      )..['commitCount'] = -1;
      json['repositories'] = [repository];
      expect(
        () => JobDetail.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  group('JobListResponse', () {
    test('liest eine Liste und lehnt fehlende Liste ab', () {
      expect(
        JobListResponse.fromJson({
          'jobs': [jobJson()],
        }).jobs,
        hasLength(1),
      );
      expect(
        () => JobListResponse.fromJson({'jobs': null}),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  group('JobOutputPage.fromJson', () {
    Map<String, Object?> page({Object? nextAfterSeq = 3}) => {
      'entries': [
        {
          'seq': 1,
          'chunks': [
            {'kind': 'text', 'text': 'Hallo\n'},
            {'kind': 'error', 'text': 'Fehler\n'},
          ],
          'createdAt': timestamp,
        },
        {
          'seq': 2,
          'chunks': [
            {'kind': 'tool', 'text': 'bash'},
          ],
          'createdAt': timestamp,
        },
      ],
      'nextAfterSeq': nextAfterSeq,
    };

    test('liest Blöcke mit Art und Sequenz', () {
      final result = JobOutputPage.fromJson(page());
      expect(result.entries.map((entry) => entry.seq), [1, 2]);
      expect(result.entries.first.chunks.last.kind, JobOutputKind.error);
      expect(result.nextAfterSeq, 3);
    });

    test('erlaubt null als Ende der Seiten', () {
      expect(
        JobOutputPage.fromJson(page(nextAfterSeq: null)).nextAfterSeq,
        isNull,
      );
    });

    test('lehnt unbekannte Blockarten und Sequenz 0 ab', () {
      final badKind = page()
        ..['entries'] = [
          {
            'seq': 1,
            'chunks': [
              {'kind': 'laut', 'text': 'x'},
            ],
            'createdAt': timestamp,
          },
        ];
      expect(
        () => JobOutputPage.fromJson(badKind),
        throwsA(isA<ApiFormatException>()),
      );
      final badSeq = page()
        ..['entries'] = [
          {'seq': 0, 'chunks': <Object?>[], 'createdAt': timestamp},
        ];
      expect(
        () => JobOutputPage.fromJson(badSeq),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  group('ChangeSet.fromJson', () {
    test('liest Freigabe-Rechte', () {
      final changeSet = ChangeSet.fromJson(changeSetJson(canApprove: false));
      expect(changeSet.canApprove, isFalse);
      expect(changeSet.mergeMethod, 'squash');
    });

    test('lehnt fehlendes canApprove ab', () {
      final json = changeSetJson()..remove('canApprove');
      expect(
        () => ChangeSet.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });
}
