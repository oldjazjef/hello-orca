import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

import '../support/localized_app.dart';

void main() {
  testWidgets('explains in English that the project is read-only', (
    tester,
  ) async {
    await tester.pumpWidget(
      localizedApp(home: const Scaffold(body: ReadOnlyNotice())),
    );
    expect(find.textContaining('Remote work is turned off'), findsOneWidget);
    expect(find.byIcon(Icons.lock_outline), findsOneWidget);
  });

  testWidgets('and in German', (tester) async {
    await tester.pumpWidget(
      localizedApp(
        home: const Scaffold(body: ReadOnlyNotice()),
        locale: const Locale('de'),
      ),
    );
    expect(find.textContaining('Remote-Arbeit ist'), findsOneWidget);
  });
}
