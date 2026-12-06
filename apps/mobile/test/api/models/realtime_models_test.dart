import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('ProjectServerMessage.fromJson', () {
    test('liest messageCreated mit Nachricht', () {
      final event = ProjectServerMessage.fromJson({
        'type': 'messageCreated',
        'projectId': projectId,
        'message': messageJson(),
      });
      expect(event, isA<MessageCreatedEvent>());
      expect((event as MessageCreatedEvent).message.body, 'Hallo @code');
    });

    test('liest messageUpdated, jobUpdated und runnerUpdated', () {
      expect(
        ProjectServerMessage.fromJson({
          'type': 'messageUpdated',
          'projectId': projectId,
          'message': messageJson(),
        }),
        isA<MessageUpdatedEvent>(),
      );
      final job = ProjectServerMessage.fromJson({
        'type': 'jobUpdated',
        'projectId': projectId,
        'job': jobJson(),
      });
      expect((job as JobUpdatedEvent).job.number, 142);
      final runner = ProjectServerMessage.fromJson({
        'type': 'runnerUpdated',
        'projectId': projectId,
        'runner': runnerJson(),
      });
      expect((runner as RunnerUpdatedEvent).runner.state.wire, 'running');
    });

    test('liest jobOutput nur mit IDs und Sequenz', () {
      final event = ProjectServerMessage.fromJson({
        'type': 'jobOutput',
        'projectId': projectId,
        'jobId': jobId,
        'seq': 7,
      });
      expect(event, isA<JobOutputEvent>());
      expect((event as JobOutputEvent).seq, 7);
    });

    test('liest subscribed und error', () {
      final subscribed = ProjectServerMessage.fromJson({
        'type': 'subscribed',
        'projectIds': [projectId],
      });
      expect((subscribed as SubscribedMessage).projectIds, [projectId]);
      final error = ProjectServerMessage.fromJson({
        'type': 'error',
        'code': 'forbidden',
        'message': 'Kein Zugriff auf diese Projekte.',
        'projectIds': [projectId],
      });
      expect((error as StreamErrorMessage).code, 'forbidden');
      expect(error.projectIds, [projectId]);
    });

    test('lehnt unbekannte Typen, Fehlercodes und Sequenz 0 ab', () {
      expect(
        () => ProjectServerMessage.fromJson({'type': 'ping'}),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => ProjectServerMessage.fromJson({
          'type': 'error',
          'code': 'boom',
          'message': 'x',
          'projectIds': <Object?>[],
        }),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => ProjectServerMessage.fromJson({
          'type': 'jobOutput',
          'projectId': projectId,
          'jobId': jobId,
          'seq': 0,
        }),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lehnt eine ungültige projectId ab', () {
      expect(
        () => ProjectServerMessage.fromJson({
          'type': 'subscribed',
          'projectIds': ['x'],
        }),
        throwsA(isA<ApiFormatException>()),
      );
      expect(
        () => ProjectServerMessage.fromJson({
          'type': 'messageCreated',
          'projectId': 'x',
          'message': messageJson(),
        }),
        throwsA(isA<OrcaException>()),
      );
    });
  });
}
