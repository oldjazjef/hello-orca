import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('Plan.fromJson', () {
    test('reads a plan with tasks and approval rights', () {
      final plan = Plan.fromJson(planJson());
      expect(plan.status, PlanStatus.proposed);
      expect(plan.canApprove, isTrue);
      expect(plan.tasks.single.targetName, 'Code-Agent');
      expect(plan.tasks.single.jobStatus, isNull);
      expect(plan.coordinatorJobNumber, 141);
    });

    test('reads the state of a task job as JobStatus', () {
      final json = planJson(status: 'executing');
      final tasks = json['tasks']! as List<Object?>;
      final task = Map<String, Object?>.of(tasks.first! as Map<String, Object?>)
        ..['jobId'] = jobId
        ..['jobNumber'] = 143
        ..['jobStatus'] = 'running';
      json['tasks'] = [task];
      final plan = Plan.fromJson(json);
      expect(plan.tasks.single.jobStatus, JobStatus.running);
      expect(plan.tasks.single.jobNumber, 143);
    });

    test('rejects an unknown plan status', () {
      expect(
        () => Plan.fromJson(planJson(status: 'egal')),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('rejects a task without a dependency list', () {
      final json = planJson();
      final tasks = json['tasks']! as List<Object?>;
      final task = Map<String, Object?>.of(tasks.first! as Map<String, Object?>)
        ..remove('dependsOn');
      json['tasks'] = [task];
      expect(() => Plan.fromJson(json), throwsA(isA<ApiFormatException>()));
    });

    test('rejects a job number below 1', () {
      final json = planJson();
      json['coordinatorJobNumber'] = 0;
      expect(() => Plan.fromJson(json), throwsA(isA<ApiFormatException>()));
    });
  });

  group('Runner.fromJson', () {
    test('reads host, owner, policy and state', () {
      final runner = Runner.fromJson(runnerJson());
      expect(runner.hostName, 'laptop');
      expect(runner.ownerName, 'Anna');
      expect(runner.policy, RunnerPolicy.ownOnly);
      expect(runner.state, RunnerState.running);
    });

    test('rejects unknown policy and state', () {
      final badPolicy = runnerJson()..['policy'] = 'anyone';
      final badState = runnerJson(state: 'kaputt');
      expect(
        () => Runner.fromJson(badPolicy),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => Runner.fromJson(badState),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('rejects a response without a list', () {
      expect(
        () => RunnerListResponse.fromJson({'runners': 'none'}),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        RunnerListResponse.fromJson({
          'runners': [runnerJson()],
        }).runners,
        hasLength(1),
      );
    });
  });
}
