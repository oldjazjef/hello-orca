import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/references.dart';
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

  testWidgets('completes @ref: in two steps and shows translated details', (
    tester,
  ) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: Composer(
            candidates: const <MentionCandidate>[],
            contextCandidates: const [
              ContextMentionCandidate(
                kind: ContextMentionKind.ref,
                key: 'mira',
                label: 'Mira',
                referenceKind: ReferenceKind.character,
              ),
              ContextMentionCandidate(
                kind: ContextMentionKind.job,
                key: '12',
                label: 'Draw the title screen',
                detail: '@coder',
                jobStatus: JobStatus.succeeded,
              ),
            ],
            onSend: (body, files) async {},
          ),
        ),
      ),
    );
    await tester.enterText(find.byKey(const Key('composer-field')), 'use @');
    await tester.pump();
    expect(find.byKey(const Key('mention-ref:')), findsOneWidget);
    expect(find.byKey(const Key('mention-job:')), findsOneWidget);

    await tester.tap(find.byKey(const Key('mention-ref:')));
    await tester.pump();
    final field = tester.widget<TextField>(
      find.byKey(const Key('composer-field')),
    );
    expect(field.controller!.text, 'use @ref:');
    expect(find.byKey(const Key('mention-ref:mira')), findsOneWidget);
    expect(find.textContaining('Character'), findsOneWidget);

    await tester.tap(find.byKey(const Key('mention-ref:mira')));
    await tester.pump();
    expect(field.controller!.text, 'use @ref:mira ');

    await tester.enterText(
      find.byKey(const Key('composer-field')),
      'like @job:',
    );
    await tester.pump();
    expect(find.textContaining('@coder · Succeeded'), findsOneWidget);
  });
}
