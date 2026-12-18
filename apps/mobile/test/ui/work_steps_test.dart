import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/work_steps.dart';

import '../support/fixtures.dart';
import '../support/localized_app.dart';

const String _stepA = '0b8f3a52-6a55-4a8e-9f0c-0c3b8f6d2a11';
const String _stepB = '1c9f4b63-7b66-4b9f-8f1d-1d4c9f7e3b22';

Job _job({
  required String id,
  required int number,
  String status = 'running',
  String? pendingDecision,
  String? workJobId,
}) => Job.fromJson({
  ...jobJson(status: status),
  'id': id,
  'number': number,
  'pendingDecision': pendingDecision,
  'changeSetStatus': pendingDecision == null ? null : 'open',
  'workJobId': workJobId,
});

void main() {
  testWidgets('lists the steps, marks the one waiting on you and opens it', (
    tester,
  ) async {
    final work = _job(id: jobId, number: 1, status: 'succeeded');
    final steps = [
      _job(id: _stepA, number: 2, workJobId: jobId),
      _job(
        id: _stepB,
        number: 3,
        status: 'succeeded',
        pendingDecision: 'approval',
        workJobId: jobId,
      ),
    ];
    String? opened;
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: WorkSteps(
            work: work,
            steps: steps,
            onOpen: (id) => opened = id,
          ),
        ),
      ),
    );
    expect(find.text('2 steps'), findsOneWidget);
    expect(find.text('Waiting on you'), findsOneWidget);
    expect(find.textContaining('Approval needed'), findsOneWidget);
    await tester.tap(find.byKey(const Key('work-step')).last);
    expect(opened, _stepB);
  });

  testWidgets('shows only the newest steps until expanded', (tester) async {
    final work = _job(id: jobId, number: 1);
    final ids = [
      for (var index = 0; index < 7; index++)
        '0b8f3a52-6a55-4a8e-9f0c-0c3b8f6d2a${(10 + index).toString()}',
    ];
    final steps = [
      for (var index = 0; index < 7; index++)
        _job(id: ids[index], number: index + 2, workJobId: jobId),
    ];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: WorkSteps(work: work, steps: steps),
          ),
        ),
      ),
    );
    expect(find.byKey(const Key('work-step')), findsNWidgets(5));
    await tester.tap(find.byKey(const Key('work-steps-more')));
    await tester.pump();
    expect(find.byKey(const Key('work-step')), findsNWidgets(7));
  });
}
