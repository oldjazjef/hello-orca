import 'package:flutter/gestures.dart';

import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/rich_body.dart';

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
    expect(find.text('Waiting for reply'), findsOneWidget);
  });

  testWidgets(
    'question in the main chat: choose options, recommendation, open thread',
    (tester) async {
      final actions = _RecordingActions();
      String? opened;
      const questionId = 'abababab-abab-4bab-8bab-abababababab';
      await tester.pumpWidget(
        localizedApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: MessageTile(
                message: ChatMessage.fromJson(
                  messageJson(
                    kind: 'agent',
                    body: 'Which database?',
                    authorName: 'Coordinator',
                    jobIdValue: jobId,
                    question: {
                      'id': questionId,
                      'status': 'pending',
                      'answerMessageId': null,
                      'options': [
                        {
                          'label': 'Postgres',
                          'description': 'Stays as before.',
                        },
                        {'label': 'SQLite', 'description': 'Local only.'},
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
                job: Job.fromJson(jobJson()),
                questionActions: actions,
                onOpenJob: (id) => opened = id,
              ),
            ),
          ),
        ),
      );
      // Like the web app, the heading names the task the question comes from.
      expect(
        find.text('Question from @code · #142 Fix the bug'),
        findsOneWidget,
      );
      expect(find.text('Recommended'), findsOneWidget);
      expect(find.text('Local only.'), findsOneWidget);
      // The copy in the main chat leads into the thread via the card, without its own job card.
      expect(find.byKey(const Key('job-card')), findsNothing);
      await tester.tap(find.text('Thread of #142 ›'));
      expect(opened, jobId);
      await tester.tap(find.byKey(const Key('question-option-1')));
      await tester.pump();
      expect(actions.answers, ['$questionId:1:']);
    },
  );

  testWidgets('answered question shows the choice and the answer', (
    tester,
  ) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          body: 'Which database?',
          authorName: 'Coordinator',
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
            'answerText': 'Only for the prototype.',
            'answeredBy': 'Eme',
            'threadId': null,
            'mirror': false,
          },
        ),
      ),
    );
    expect(find.text('Answered'), findsOneWidget);
    expect(find.text('Chosen'), findsOneWidget);
    expect(
      find.text('Eme chose "SQLite": Only for the prototype.'),
      findsOneWidget,
    );
    expect(find.byKey(const Key('question-text')), findsNothing);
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

  testWidgets('image: shows the smaller version in the chat', (
    tester,
  ) async {
    final full = <String>[];
    final small = <String>[];
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(kind: 'agent', attachments: [attachmentJson()]),
            ),
            imageLoader: (id) async {
              full.add(id);
              return Uint8List.fromList(_onePixelPng);
            },
            thumbnailLoader: (id) async {
              small.add(id);
              return Uint8List.fromList(_onePixelPng);
            },
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(small, [attachmentId]);
    expect(full, isEmpty);
  });

  testWidgets('job references in the text open that job', (tester) async {
    int? opened;
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: JobLinks(
            has: (number) => number == 12,
            open: (number) => opened = number,
            child: MessageTile(
              message: ChatMessage.fromJson(
                messageJson(kind: 'agent', body: 'Ready in #12, not in #99'),
              ),
            ),
          ),
        ),
      ),
    );
    final text = tester.widget<RichText>(
      find.byWidgetPredicate(
        (widget) =>
            widget is RichText &&
            widget.text.toPlainText().contains('Ready in'),
      ),
    );
    final spans = <TextSpan>[];
    text.text.visitChildren((span) {
      if (span is TextSpan) {
        spans.add(span);
      }
      return true;
    });
    final link = spans.firstWhere((span) => span.text == '#12');
    expect(link.recognizer, isNotNull);
    (link.recognizer! as TapGestureRecognizer).onTap!();
    expect(opened, 12);
    expect(
      spans
          .firstWhere((span) => span.text?.contains('#99') ?? false)
          .recognizer,
      isNull,
    );
  });

  testWidgets('card only: a task root below its request shows just the card', (
    tester,
  ) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(
                kind: 'system',
                body: 'Task for @code: Build the start page',
                authorName: null,
                jobIdValue: jobId,
              ),
            ),
            job: Job.fromJson(jobJson()),
            cardOnly: true,
          ),
        ),
      ),
    );
    expect(find.byKey(const Key('attached-job-card')), findsOneWidget);
    expect(find.text('Task for @code: Build the start page'), findsNothing);
  });

  testWidgets('previews on the card open the image directly', (tester) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: MessageTile(
              message: ChatMessage.fromJson(
                messageJson(
                  kind: 'job_status',
                  authorName: null,
                  jobIdValue: jobId,
                ),
              ),
              job: Job.fromJson(jobJson()),
              onOpenJob: (_) => fail('opens the image, not the thread'),
              imageLoader: (_) async => Uint8List.fromList(_onePixelPng),
              previews: [ChatAttachment.fromJson(attachmentJson())],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('job-preview')));
    await tester.pumpAndSettle();
    expect(find.byType(ImageGalleryScreen), findsOneWidget);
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
    expect(find.text('Wartet auf Antwort'), findsOneWidget);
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

  testWidgets('job card: progress, attempt and newest reply', (tester) async {
    final job = Job.fromJson({
      ...jobJson(),
      'attempt': 2,
      'activity': 'Writing tests for the login',
      'latestReply': {
        'messageId': messageId,
        'body': 'Interim: **3 of 5** tests green',
        'createdAt': timestamp,
      },
    });
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: JobCard(job: job, now: DateTime.utc(2026, 1, 2, 4)),
        ),
      ),
    );
    expect(find.textContaining('#142 (attempt 2)'), findsOneWidget);
    expect(find.text('Writing tests for the login'), findsOneWidget);
    expect(find.byKey(const Key('job-latest-reply')), findsOneWidget);
    expect(
      find.textContaining('Interim: 3 of 5 tests green', findRichText: true),
      findsOneWidget,
    );
  });

  testWidgets('job card: conflict instead of succeeded, without progress', (
    tester,
  ) async {
    final job = Job.fromJson({
      ...jobJson(status: 'succeeded'),
      'changeSetStatus': 'conflict',
    });
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(body: JobCard(job: job)),
      ),
    );
    expect(find.text('Conflict'), findsOneWidget);
    expect(find.byKey(const Key('job-progress')), findsNothing);
  });

  testWidgets('Markdown: code block and bold text', (tester) async {
    await pumpTile(
      tester,
      ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          authorName: 'Code-Agent',
          body: 'This is **important**:\n\n```ts\nconst x = 1;\n```',
        ),
      ),
    );
    expect(find.byKey(const Key('code-block')), findsOneWidget);
    expect(
      find.textContaining('This is important:', findRichText: true),
      findsOneWidget,
    );
  });

  testWidgets('files: image from Files and chip for other files', (
    tester,
  ) async {
    final loaded = <String>[];
    final png = Uint8List.fromList(_onePixelPng);
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: MessageTile(
            message: ChatMessage.fromJson(
              messageJson(
                body: '',
                files: [
                  {
                    'fileId': '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
                    'path': 'chat/photo.png',
                    'fileName': 'photo.png',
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

/// A PNG with one transparent pixel.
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
