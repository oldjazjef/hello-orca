import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('Plan.fromJson', () {
    test('liest Plan mit Aufgaben und Freigabe-Rechten', () {
      final plan = Plan.fromJson(planJson());
      expect(plan.status, PlanStatus.proposed);
      expect(plan.canApprove, isTrue);
      expect(plan.tasks.single.targetName, 'Code-Agent');
      expect(plan.tasks.single.jobStatus, isNull);
      expect(plan.coordinatorJobNumber, 141);
    });

    test('liest den Stand eines Aufgaben-Jobs als JobStatus', () {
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

    test('lehnt einen unbekannten Plan-Status ab', () {
      expect(
        () => Plan.fromJson(planJson(status: 'egal')),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lehnt eine Aufgabe ohne Abhängigkeitsliste ab', () {
      final json = planJson();
      final tasks = json['tasks']! as List<Object?>;
      final task = Map<String, Object?>.of(tasks.first! as Map<String, Object?>)
        ..remove('dependsOn');
      json['tasks'] = [task];
      expect(() => Plan.fromJson(json), throwsA(isA<ApiFormatException>()));
    });

    test('lehnt eine Job-Nummer unter 1 ab', () {
      final json = planJson();
      json['coordinatorJobNumber'] = 0;
      expect(() => Plan.fromJson(json), throwsA(isA<ApiFormatException>()));
    });
  });

  group('Runner.fromJson', () {
    test('liest Host, Besitzer, Policy und Zustand', () {
      final runner = Runner.fromJson(runnerJson());
      expect(runner.hostName, 'laptop');
      expect(runner.ownerName, 'Anna');
      expect(runner.policy, RunnerPolicy.ownOnly);
      expect(runner.state, RunnerState.running);
    });

    test('lehnt unbekannte Policy und Zustand ab', () {
      final badPolicy = runnerJson()..['policy'] = 'jeder';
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

    test('lehnt eine Antwort ohne Liste ab', () {
      expect(
        () => RunnerListResponse.fromJson({'runners': 'keine'}),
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
