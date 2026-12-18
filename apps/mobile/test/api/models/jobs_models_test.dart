import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('Job.fromJson', () {
    test('reads a job with status and repository aliases', () {
      final job = Job.fromJson(jobJson());
      expect(job.number, 142);
      expect(job.status, JobStatus.running);
      expect(job.status.isActive, isTrue);
      expect(job.repositoryAliases, ['backend', 'web']);
      expect(job.hostName, 'laptop');
    });

    test(
      'reads the work of a sub-task and the plan (optional for older servers)',
      () {
        final plain = Job.fromJson(jobJson());
        expect(plain.workJobId, isNull);
        expect(plain.isSubTask, isFalse);
        expect(plain.workThreadId, plain.threadRootMessageId);
        expect(plain.plan, isNull);

        final step = Job.fromJson({
          ...jobJson(),
          'workJobId': runnerId,
          'workThreadId': threadId,
          'plan': {'id': planId, 'status': 'proposed'},
        });
        expect(step.isSubTask, isTrue);
        expect(step.workJobId, runnerId);
        expect(step.workThreadId, threadId);
        expect(step.plan?.id, planId);
        expect(step.plan?.status, PlanStatus.proposed);
        expect(
          () => Job.fromJson({...jobJson(), 'workJobId': 'nope'}),
          throwsA(isA<ApiFormatException>()),
        );
      },
    );

    test('knows all statuses and marks only open ones as active', () {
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

    test('rejects a number given as text', () {
      final json = jobJson()..['number'] = '142';
      expect(() => Job.fromJson(json), throwsA(isA<ApiFormatException>()));
    });

    test('rejects a repository alias that is a number', () {
      final json = jobJson()..['repositoryAliases'] = [42];
      expect(() => Job.fromJson(json), throwsA(isA<ApiFormatException>()));
    });
  });

  group('JobDetail.fromJson', () {
    test('reads repositories, change set and job', () {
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

    test('rejects an invalid change set status', () {
      final json = jobDetailJson()
        ..['changeSet'] = changeSetJson(status: 'fertig');
      expect(
        () => JobDetail.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('rejects a repository with a negative commit count', () {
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
    test('reads a list and rejects a missing list', () {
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
            {'kind': 'text', 'text': 'Hello\n'},
            {'kind': 'error', 'text': 'Error\n'},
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

    test('reads blocks with kind and sequence', () {
      final result = JobOutputPage.fromJson(page());
      expect(result.entries.map((entry) => entry.seq), [1, 2]);
      expect(result.entries.first.chunks.last.kind, JobOutputKind.error);
      expect(result.nextAfterSeq, 3);
    });

    test('allows null as the end of the pages', () {
      expect(
        JobOutputPage.fromJson(page(nextAfterSeq: null)).nextAfterSeq,
        isNull,
      );
    });

    test('rejects unknown block kinds and sequence 0', () {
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
