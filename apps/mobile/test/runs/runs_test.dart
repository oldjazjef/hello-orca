import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/runs/runs.dart';

import '../support/fixtures.dart';

final DateTime now = DateTime.utc(2026, 1, 2, 5);

Job job({
  String id = jobId,
  int number = 142,
  int attempt = 1,
  String status = 'running',
  String? changeSetStatus,
  String? pendingDecision,
  String? closedAt,
  String? flowArchivedAt,
  String createdAt = timestamp,
  List<String> dependsOn = const [],
  String? workJobId,
}) => Job.fromJson({
  ...jobJson(status: status),
  'id': id,
  'number': number,
  'attempt': attempt,
  'changeSetStatus': changeSetStatus,
  'pendingDecision': pendingDecision,
  'closedAt': closedAt,
  'flowArchivedAt': flowArchivedAt,
  'createdAt': createdAt,
  'dependsOnJobIds': dependsOn,
  'workJobId': workJobId,
});

const String otherId = 'f2647586-97a8-4bac-8da4-f26374859607';

void main() {
  RunGroup groupOf(Job value, [List<Job> others = const []]) =>
      runGroupOf(value, {
        for (final other in [value, ...others]) other.id: other,
      }, now);

  test(
    'working jobs are active, failed or open PRs inactive, done resolved',
    () {
      expect(groupOf(job()), RunGroup.active);
      expect(groupOf(job(status: 'waiting_for_input')), RunGroup.active);
      expect(groupOf(job(status: 'failed')), RunGroup.inactive);
      expect(
        groupOf(job(status: 'succeeded', changeSetStatus: 'open')),
        RunGroup.inactive,
      );
      expect(
        groupOf(job(status: 'succeeded', changeSetStatus: 'merged')),
        RunGroup.resolved,
      );
      expect(groupOf(job(status: 'succeeded')), RunGroup.resolved);
      expect(groupOf(job(status: 'cancelled')), RunGroup.resolved);
    },
  );

  test('change sets waiting for your decision are active and marked', () {
    final approval = job(
      status: 'succeeded',
      changeSetStatus: 'open',
      pendingDecision: 'approval',
    );
    expect(approval.pendingDecision, PendingDecision.approval);
    expect(groupOf(approval), RunGroup.active);
    final groups = runGroups([approval], now);
    expect(groups[RunGroup.active]!.single.attention, isTrue);
    expect(groups[RunGroup.active]!.single.icon, RunIcon.attention);
    // Unknown values from newer servers count as nothing pending.
    expect(job(pendingDecision: 'later').pendingDecision, isNull);
  });

  test(
    'closed jobs and archived flows are resolved, unless the job is working',
    () {
      expect(
        groupOf(job(status: 'failed', closedAt: timestamp)),
        RunGroup.resolved,
      );
      expect(
        groupOf(job(status: 'failed', flowArchivedAt: timestamp)),
        RunGroup.resolved,
      );
      expect(groupOf(job(flowArchivedAt: timestamp)), RunGroup.active);
    },
  );

  test('a queued job is inactive after an hour or while a predecessor is unfinished', () {
    expect(
      groupOf(job(status: 'queued', createdAt: '2026-01-02T04:30:00.000Z')),
      RunGroup.active,
    );
    expect(
      groupOf(job(status: 'queued', createdAt: '2026-01-02T03:00:00.000Z')),
      RunGroup.inactive,
    );
    final predecessor = job(id: otherId, number: 141);
    expect(
      groupOf(
        job(
          status: 'queued',
          createdAt: '2026-01-02T04:30:00.000Z',
          dependsOn: [otherId],
        ),
        [predecessor],
      ),
      RunGroup.inactive,
    );
  });

  test('groups sort attention first and keep only the newest attempt', () {
    final groups = runGroups([
      job(),
      job(id: otherId, number: 7, status: 'waiting_for_input'),
      job(
        id: 'a3647586-97a8-4bac-8da4-f26374859607',
        number: 142,
        attempt: 2,
        status: 'failed',
      ),
    ], now);
    final active = groups[RunGroup.active]!;
    expect(active.map((item) => item.job.number), [7]);
    expect(active.single.attention, isTrue);
    expect(active.single.icon, RunIcon.attention);
    expect(groups[RunGroup.inactive]!.single.job.attempt, 2);
    expect(groups[RunGroup.inactive]!.single.icon, RunIcon.failed);
  });

  test(
    'older servers without dependsOnJobIds and flowArchivedAt still parse',
    () {
      final json = jobJson()
        ..remove('dependsOnJobIds')
        ..remove('flowArchivedAt');
      final parsed = Job.fromJson(json);
      expect(parsed.dependsOnJobIds, isEmpty);
      expect(parsed.flowArchivedAt, isNull);
    },
  );

  test(
    'a work is one entry: its steps fold in and the step needing you leads',
    () {
      const stepId = '0b8f3a52-6a55-4a8e-9f0c-0c3b8f6d2a11';
      final work = job(status: 'succeeded');
      final running = job(id: otherId, number: 143, workJobId: jobId);
      final approval = job(
        id: stepId,
        number: 144,
        status: 'succeeded',
        changeSetStatus: 'open',
        pendingDecision: 'approval',
        workJobId: jobId,
      );
      final groups = runGroups([work, running, approval], now);
      final entries = groups.values.expand((items) => items).toList();
      expect(entries, hasLength(1));
      final entry = groups[RunGroup.active]!.single;
      expect(entry.job.id, stepId);
      expect(entry.titleJob.id, jobId);
      expect(entry.steps, 2);
      expect(entry.attention, isTrue);
    },
  );

  test('a step whose work is unknown stays its own entry', () {
    final step = job(id: otherId, number: 143, workJobId: jobId);
    final entry = runGroups([step], now)[RunGroup.active]!.single;
    expect(entry.job.id, otherId);
    expect(entry.steps, 0);
  });
}
