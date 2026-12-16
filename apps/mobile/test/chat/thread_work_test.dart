import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/chat/thread_work.dart';

import '../support/fixtures.dart';

Job job({
  required String id,
  required int number,
  required String status,
  String agentHandle = 'code',
  bool coordinator = false,
}) => Job.fromJson({
  ...jobJson(status: status),
  'id': id,
  'number': number,
  'agentHandle': agentHandle,
  'coordinator': coordinator,
});

void main() {
  test('finds the latest continuation and ignores coordinator replies', () {
    final root = job(id: jobId, number: 5, status: 'succeeded');
    final statusReply = job(
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      number: 6,
      status: 'succeeded',
      agentHandle: 'koordinator',
      coordinator: true,
    );
    final continuation = job(
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      number: 7,
      status: 'running',
    );
    expect(latestThreadJob(root, [statusReply]), same(root));
    expect(
      latestThreadJob(root, [statusReply, continuation]),
      same(continuation),
    );
  });

  test('continues finished jobs and finished coordinator runs', () {
    bool continues(String status, {bool coordinator = false}) =>
        continuesOnReply(
          job(id: jobId, number: 1, status: status, coordinator: coordinator),
        );
    expect(continues('succeeded'), isTrue);
    expect(continues('cancelled'), isTrue);
    expect(continues('failed'), isFalse);
    expect(continues('running'), isFalse);
    expect(continues('failed', coordinator: true), isTrue);
    expect(continues('queued', coordinator: true), isFalse);
  });
}
