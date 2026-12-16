import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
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
    expect(find.text('Wartet auf Antwort'), findsOneWidget);
  });

  testWidgets(
    'Frage im Hauptchat: Optionen wählen, Empfehlung, Thread öffnen',
    (tester) async {
      final actions = _RecordingActions();
      String? opened;
      const questionId = 'abababab-abab-4bab-8bab-abababababab';
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: MessageTile(
                message: ChatMessage.fromJson(
                  messageJson(
                    kind: 'agent',
                    body: 'Welche Datenbank?',
                    authorName: 'Koordinator',
                    jobIdValue: jobId,
                    question: {
                      'id': questionId,
                      'status': 'pending',
                      'answerMessageId': null,
                      'options': [
                        {
                          'label': 'Postgres',
                          'description': 'Bleibt wie bisher.',
                        },
                        {'label': 'SQLite', 'description': 'Nur lokal.'},
                      ],
                      'recommended': 0,
                      'choice': null,
                      'answerText': null,
                      'answeredBy': null,
                      'threadId': null,
                      'mirror': true,
                    },
                  ),
                ),
                questionActions: actions,
                onOpenJob: (id) => opened = id,
              ),
            ),
          ),
        ),
      );
      expect(find.text('Empfohlen'), findsOneWidget);
      expect(find.text('Nur lokal.'), findsOneWidget);
      // Die Kopie im Hauptchat führt über die Karte in den Thread, ohne eigene Job-Karte.
      expect(find.byKey(const Key('job-card')), findsNothing);
      await tester.tap(find.text('Thread öffnen ›'));
      expect(opened, jobId);
      await tester.tap(find.byKey(const Key('question-option-1')));
      await tester.pump();
      expect(actions.answers, ['$questionId:1:']);
    },
  );

  testWidgets('Beantwortete Frage zeigt Wahl und Antwort', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          body: 'Welche Datenbank?',
          authorName: 'Koordinator',
          question: {
            'id': 'abababab-abab-4bab-8bab-abababababab',
            'status': 'answered',
            'answerMessageId': 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
            'options': [
              {'label': 'Postgres', 'description': ''},
              {'label': 'SQLite', 'description': ''},
            ],
            'recommended': 0,
            'choice': 1,
            'answerText': 'Nur für den Prototyp.',
            'answeredBy': 'Eme',
            'threadId': null,
            'mirror': false,
          },
        ),
      ),
    );
    expect(find.text('Beantwortet'), findsOneWidget);
    expect(find.text('Gewählt'), findsOneWidget);
    expect(
      find.text('Eme hat «SQLite» gewählt: Nur für den Prototyp.'),
      findsOneWidget,
    );
    expect(find.byKey(const Key('question-text')), findsNothing);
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

  testWidgets('Job-Karte: Fortschritt, Versuch und neueste Antwort', (
    tester,
  ) async {
    final job = Job.fromJson({
      ...jobJson(),
      'attempt': 2,
      'activity': 'Schreibt Tests für den Login',
      'latestReply': {
        'messageId': messageId,
        'body': 'Zwischenstand: **3 von 5** Tests grün',
        'createdAt': timestamp,
      },
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: JobCard(job: job, now: DateTime.utc(2026, 1, 2, 4)),
        ),
      ),
    );
    expect(find.textContaining('#142 (Versuch 2)'), findsOneWidget);
    expect(find.text('Schreibt Tests für den Login'), findsOneWidget);
    expect(find.byKey(const Key('job-latest-reply')), findsOneWidget);
    expect(
      find.textContaining(
        'Zwischenstand: 3 von 5 Tests grün',
        findRichText: true,
      ),
      findsOneWidget,
    );
  });

  testWidgets('Job-Karte: Konflikt statt Erfolgreich, ohne Fortschritt', (
    tester,
  ) async {
    final job = Job.fromJson({
      ...jobJson(status: 'succeeded'),
      'changeSetStatus': 'conflict',
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: JobCard(job: job)),
      ),
    );
    expect(find.text('Konflikt'), findsOneWidget);
    expect(find.byKey(const Key('job-progress')), findsNothing);
  });

  testWidgets('Markdown: Code-Block und fetter Text', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          authorName: 'Code-Agent',
          body: 'Das ist **wichtig**:\n\n```ts\nconst x = 1;\n```',
        ),
      ),
    );
    expect(find.byKey(const Key('code-block')), findsOneWidget);
    expect(
      find.textContaining('Das ist wichtig:', findRichText: true),
      findsOneWidget,
    );
  });

  testWidgets('Dateien: Bild aus der Ablage und Chip für andere Dateien', (
    tester,
  ) async {
    final loaded = <String>[];
    final png = Uint8List.fromList(_onePixelPng);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(
                body: '',
                files: [
                  {
                    'fileId': '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
                    'path': 'chat/foto.png',
                    'fileName': 'foto.png',
                    'mimeType': 'image/png',
                    'sizeBytes': 2048,
                  },
                  {
                    'fileId': null,
                    'path': 'docs/plan.pdf',
                    'fileName': 'plan.pdf',
                    'mimeType': 'application/pdf',
                    'sizeBytes': 2400000,
                  },
                ],
              ),
            ),
            fileLoader: (id) async {
              loaded.add(id);
              return png;
            },
          ),
        ),
      ),
    );
    await tester.pump();
    expect(loaded, ['1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d']);
    expect(find.byKey(const Key('file-chip')), findsOneWidget);
    expect(find.text('plan.pdf'), findsOneWidget);
    expect(find.text('2.3 MB'), findsOneWidget);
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

class _RecordingActions implements QuestionActions {
  final List<String> answers = <String>[];

  @override
  Future<void> answerQuestion(
    String questionId, {
    int? choice,
    String text = '',
  }) async {
    answers.add('$questionId:${choice ?? ''}:$text');
  }
}
