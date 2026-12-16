import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/runs_view.dart';

import '../support/fixtures.dart';
import '../support/localized_app.dart';

void main() {
  testWidgets(
    'shows the groups, hides resolved runs until asked and opens a thread',
    (tester) async {
      String? opened;
      final jobs = [
        Job.fromJson({
          ...jobJson(status: 'waiting_for_input'),
          'instruction': '@code Ask me something',
        }),
        Job.fromJson({
          ...jobJson(status: 'succeeded'),
          'id': 'f2647586-97a8-4bac-8da4-f26374859607',
          'number': 7,
          'instruction': 'Done already',
          'finishedAt': timestamp,
        }),
      ];
      await tester.pumpWidget(
        localizedApp(
          home: Scaffold(
            body: RunsView(
              jobs: jobs,
              onOpen: (id) => opened = id,
              now: DateTime.utc(2026, 1, 2, 4),
            ),
          ),
        ),
      );
      expect(find.text('ACTIVE  ·  1'), findsOneWidget);
      expect(find.text('Ask me something'), findsOneWidget);
      expect(find.text('Waiting on you'), findsOneWidget);
      expect(find.text('Done already'), findsNothing);

      await tester.tap(find.text('Show 1 resolved'));
      await tester.pump();
      expect(find.text('Done already'), findsOneWidget);

      await tester.tap(find.text('Ask me something'));
      expect(opened, jobId);
    },
  );
}
