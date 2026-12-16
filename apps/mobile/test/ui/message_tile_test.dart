import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';

import '../support/fixtures.dart';
import '../support/localized_app.dart';

Future<void> pumpTile(
  WidgetTester tester,
  ChatMessage message, {
  void Function(String)? onOpenJob,
  Locale locale = const Locale('en'),
}) {
  return tester.pumpWidget(
    localizedApp(
      locale: locale,
      home: Scaffold(
        body: MessageTile(message: message, onOpenJob: onOpenJob),
      ),
    ),
  );
}

void main() {
  testWidgets('human: name and text', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(messageJson(body: 'Hello team')),
    );
    expect(find.text('Anna'), findsOneWidget);
    expect(find.text('Hello team'), findsOneWidget);
  });

  testWidgets('agent: name with badge and open question', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          body: 'Which branch?',
          authorName: 'Code-Agent',
          question: {'status': 'pending', 'answerMessageId': null},
        ),
      ),
    );
    expect(find.text('Code-Agent'), findsOneWidget);
    expect(find.text('Agent'), findsOneWidget);
    expect(find.text('Which branch?'), findsOneWidget);
    expect(
      find.text('Waiting for reply: answer in the thread'),
      findsOneWidget,
    );
  });

  testWidgets('job status: card that opens the job', (tester) async {
    String? opened;
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'job_status',
          body: 'Job #142 started',
          authorName: null,
          jobIdValue: jobId,
        ),
      ),
      onOpenJob: (id) => opened = id,
    );
    expect(find.text('Job #142 started'), findsOneWidget);
    await tester.tap(find.byKey(const Key('job-card')));
    expect(opened, jobId);
  });

  testWidgets('job card: status, number, title without @mention and agent', (
    tester,
  ) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(
                body: '@code Build the start page',
                jobIdValue: jobId,
              ),
            ),
            job: Job.fromJson(jobJson()),
          ),
        ),
      ),
    );
    expect(find.text('Running'), findsOneWidget);
    expect(find.textContaining('#142 '), findsOneWidget);
    expect(find.text('Open ›'), findsOneWidget);
  });

  testWidgets('image: loads the bytes through the loader', (tester) async {
    final requested = <String>[];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(kind: 'agent', attachments: [attachmentJson()]),
            ),
            imageLoader: (id) async {
              requested.add(id);
              return Uint8List.fromList(_onePixelPng);
            },
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(requested, [attachmentId]);
    expect(find.byType(Image), findsOneWidget);
  });

  testWidgets('german: labels follow the locale', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          authorName: 'Code-Agent',
          question: {'status': 'pending', 'answerMessageId': null},
        ),
      ),
      locale: const Locale('de'),
    );
    expect(
      find.text('Wartet auf Antwort: im Thread antworten'),
      findsOneWidget,
    );
  });

  testWidgets('system: notice without an author', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(kind: 'system', body: 'Runner started', authorName: null),
      ),
    );
    expect(find.text('Runner started'), findsOneWidget);
    expect(find.text('Anna'), findsNothing);
  });
}

/// A PNG with one transparent pixel.
const List<int> _onePixelPng = [
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, //
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00,
  0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];
