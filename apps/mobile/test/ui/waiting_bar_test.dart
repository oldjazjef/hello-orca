import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/waiting_bar.dart';

import '../support/fixtures.dart';
import '../support/localized_app.dart';

Job _job(int number, Map<String, Object?> overrides) => Job.fromJson({
  ...jobJson(),
  'id': '00000000-0000-4000-8000-${number.toString().padLeft(12, '0')}',
  'number': number,
  ...overrides,
});

void main() {
  test('waitingItems: newest first, newest attempt only, no closed jobs', () {
    final items = waitingItems([
      _job(1, {'status': 'succeeded', 'pendingDecision': 'approval'}),
      _job(2, {'status': 'waiting_for_input'}),
      _job(3, {'status': 'succeeded', 'pendingDecision': 'conflict'}),
      _job(4, {'status': 'running'}),
      _job(5, {
        'status': 'succeeded',
        'pendingDecision': 'approval',
        'closedAt': '2026-12-06T10:00:00.000Z',
      }),
    ]);
    expect(items.map((item) => (item.job.number, item.kind)), [
      (3, WaitingKind.conflict),
      (2, WaitingKind.question),
      (1, WaitingKind.approval),
    ]);
  });

  testWidgets('bar: merge and open right above the composer, more on demand', (
    tester,
  ) async {
    final approved = <int>[];
    final opened = <String>[];
    final jobs = [
      _job(1, {'status': 'succeeded', 'pendingDecision': 'approval'}),
      _job(2, {'status': 'waiting_for_input'}),
      _job(3, {'status': 'succeeded', 'pendingDecision': 'conflict'}),
    ];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: WaitingBar(
            jobs: jobs,
            onOpen: opened.add,
            onApprove: (job) => approved.add(job.number),
          ),
        ),
      ),
    );
    expect(find.byKey(const Key('waiting-item')), findsNWidgets(2));
    await tester.tap(find.byKey(const Key('waiting-more')));
    await tester.pump();
    expect(find.byKey(const Key('waiting-item')), findsNWidgets(3));
    await tester.tap(find.byKey(const Key('waiting-approve')));
    expect(approved, [1]);
    await tester.tap(find.byKey(const Key('waiting-open')).first);
    expect(opened, [jobs[2].id]);
  });
}
