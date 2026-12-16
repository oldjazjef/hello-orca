import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';
import 'package:orca_mobile/src/ui/composer.dart';

import '../support/localized_app.dart';

void main() {
  testWidgets('attach a photo, remove it, and send without text', (
    tester,
  ) async {
    final sent = <(String, List<PendingFile>)>[];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: Composer(
            candidates: const <MentionCandidate>[],
            onSend: (body, files) async => sent.add((body, files)),
            onPickFiles: () async => [
              (name: 'a.jpg', bytes: Uint8List.fromList([1])),
              (name: 'b.jpg', bytes: Uint8List.fromList([2])),
            ],
          ),
        ),
      ),
    );
    final send = find.byKey(const Key('send-button'));
    expect(tester.widget<FilledButton>(send).onPressed, isNull);

    await tester.tap(find.byKey(const Key('file-button')));
    await tester.pump();
    expect(find.text('a.jpg'), findsOneWidget);
    expect(find.text('b.jpg'), findsOneWidget);

    await tester.tap(
      find.descendant(
        of: find.byKey(const Key('pending-file-0')),
        matching: find.byIcon(Icons.close),
      ),
    );
    await tester.pump();
    expect(find.text('a.jpg'), findsNothing);

    await tester.tap(send);
    await tester.pump();
    expect(sent, hasLength(1));
    expect(sent.single.$1, '');
    expect(sent.single.$2.single.name, 'b.jpg');
    expect(find.text('b.jpg'), findsNothing);
  });
}
