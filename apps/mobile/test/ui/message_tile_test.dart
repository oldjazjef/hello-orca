import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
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
    expect(find.text('Code-Agent (Agent)'), findsOneWidget);
    expect(find.text('Welcher Branch?'), findsOneWidget);
    expect(find.text('Offene Frage: Antwort im Thread senden'), findsOneWidget);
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
    await tester.tap(find.text('Job #142 gestartet'));
    expect(opened, jobId);
  });

  testWidgets('System: zentrierter Hinweis ohne Autor', (tester) async {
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
