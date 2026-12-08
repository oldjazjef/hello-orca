import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';

import '../support/fixtures.dart';

Future<void> pumpTile(
  WidgetTester tester,
  ChatMessage message, {
  void Function(String)? onOpenJob,
}) {
  return tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: MessageTile(message: message, onOpenJob: onOpenJob),
      ),
    ),
  );
}

void main() {
  testWidgets('Mensch: Name und Text', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(messageJson(body: 'Hallo Team')),
    );
    expect(find.text('Anna'), findsOneWidget);
    expect(find.text('Hallo Team'), findsOneWidget);
  });

  testWidgets('Agent: Name mit Kennzeichnung und offene Frage', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          body: 'Welcher Branch?',
          authorName: 'Code-Agent',
          question: {'status': 'pending', 'answerMessageId': null},
        ),
      ),
    );
    expect(find.text('Code-Agent'), findsOneWidget);
    expect(find.text('Agent'), findsOneWidget);
    expect(find.text('Welcher Branch?'), findsOneWidget);
    expect(
      find.text('Wartet auf Antwort: im Thread antworten'),
      findsOneWidget,
    );
  });

  testWidgets('Job-Status: Karte, die den Job öffnet', (tester) async {
    String? opened;
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'job_status',
          body: 'Job #142 gestartet',
          authorName: null,
          jobIdValue: jobId,
        ),
      ),
      onOpenJob: (id) => opened = id,
    );
    expect(find.text('Job #142 gestartet'), findsOneWidget);
    await tester.tap(find.byKey(const Key('job-card')));
    expect(opened, jobId);
  });

  testWidgets('Job-Karte: Status, Nummer, Titel ohne @mention und Agent', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(body: '@code Baue den Start', jobIdValue: jobId),
            ),
            job: Job.fromJson(jobJson()),
          ),
        ),
      ),
    );
    expect(find.text('Läuft'), findsOneWidget);
    expect(find.textContaining('#142 '), findsOneWidget);
    expect(find.text('Öffnen ›'), findsOneWidget);
  });

  testWidgets('Bild: lädt die Bytes über den Loader', (tester) async {
    final requested = <String>[];
    await tester.pumpWidget(
      MaterialApp(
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

  testWidgets('System: Hinweis ohne Autor', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(kind: 'system', body: 'Runner gestartet', authorName: null),
      ),
    );
    expect(find.text('Runner gestartet'), findsOneWidget);
    expect(find.text('Anna'), findsNothing);
  });
}

/// Ein PNG mit einem transparenten Pixel.
const List<int> _onePixelPng = [
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, //
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00,
  0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];
