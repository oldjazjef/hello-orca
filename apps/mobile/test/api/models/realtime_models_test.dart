import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('ProjectServerMessage.fromJson', () {
    test('reads messageCreated with a message', () {
      final event = ProjectServerMessage.fromJson({
        'type': 'messageCreated',
        'projectId': projectId,
        'message': messageJson(),
      });
      expect(event, isA<MessageCreatedEvent>());
      expect((event as MessageCreatedEvent).message.body, 'Hello @code');
    });

    test('reads messageUpdated, jobUpdated and runnerUpdated', () {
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

    test('reads jobOutput with only IDs and sequence', () {
      final event = ProjectServerMessage.fromJson({
        'type': 'jobOutput',
        'projectId': projectId,
        'jobId': jobId,
        'seq': 7,
      });
      expect(event, isA<JobOutputEvent>());
      expect((event as JobOutputEvent).seq, 7);
    });

    test('reads subscribed and error', () {
      final subscribed = ProjectServerMessage.fromJson({
        'type': 'subscribed',
        'projectIds': [projectId],
      });
      expect((subscribed as SubscribedMessage).projectIds, [projectId]);
      final error = ProjectServerMessage.fromJson({
        'type': 'error',
        'code': 'forbidden',
        'message': 'No access to these projects.',
        'projectIds': [projectId],
      });
      expect((error as StreamErrorMessage).code, 'forbidden');
      expect(error.projectIds, [projectId]);
    });

    test('rejects unknown types, error codes and sequence 0', () {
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

    test('rejects an invalid projectId', () {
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
