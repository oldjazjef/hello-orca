import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/review.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/chat/review_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/review_panel.dart';

import '../support/fixtures.dart';
import '../support/localized_app.dart';

/// A 200x100 PNG.
final Uint8List _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAMgAAABkAQAAAADr/UKmAAAAIElEQVR42u3JMQEAAAwCIPuX1gRLMHhJLzHGGGOMMY9np/C6xAvwsCwAAAAASUVORK5CYII=',
);

void main() {
  late _RecordingReviews actions;

  setUp(() => actions = _RecordingReviews());

  Future<void> pump(
    WidgetTester tester,
    Map<String, Object?> question, {
    bool readOnly = false,
    Locale locale = const Locale('en'),
  }) async {
    tester.view.physicalSize = const Size(390, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      localizedApp(
        locale: locale,
        home: Scaffold(
          body: SingleChildScrollView(
            child: MessageTile(
              message: ChatMessage.fromJson(
                messageJson(
                  kind: 'agent',
                  body: 'Does Mira fit?',
                  question: question,
                ),
              ),
              reviewActions: readOnly ? null : actions,
              fileLoader: (_) async => _png,
            ),
          ),
        ),
      ),
    );
    // Images are decoded outside the test's fake time.
    await tester.runAsync(
      () => precacheImage(
        MemoryImage(_png),
        tester.element(find.byType(MessageTile)),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, String key) async {
    await tester.tap(find.byKey(Key(key)));
    await tester.pumpAndSettle();
  }

  bool sendEnabled(WidgetTester tester) =>
      tester
          .widget<FilledButton>(find.byKey(const Key('review-send')))
          .onPressed !=
      null;

  testWidgets('sends one verdict per image with comment and marks', (
    tester,
  ) async {
    await pump(tester, reviewQuestionJson());
    expect(find.text('Waiting for review'), findsOneWidget);
    expect(find.text('Reference: Mira'), findsOneWidget);
    expect(find.byKey(const Key('question-text')), findsNothing);
    expect(sendEnabled(tester), isFalse);
    expect(find.text('Decide on every image first (2 open).'), findsOneWidget);

    await tap(tester, 'review-approve-0');
    await tap(tester, 'review-reject-1');
    await tester.enterText(
      find.byKey(const Key('review-comment-1')),
      'Hair is brown ',
    );
    await tap(tester, 'review-mark-1');
    expect(find.byType(ReviewMarkScreen), findsOneWidget);
    await tester.tapAt(
      tester.getCenter(find.byKey(const Key('review-mark-image'))),
    );
    await tester.pumpAndSettle();
    await tap(tester, 'review-mark-done');
    expect(find.text('Mark spots (1)'), findsOneWidget);
    expect(find.byKey(const Key('review-mark-dot-0')), findsOneWidget);

    await tester.enterText(
      find.byKey(const Key('review-overall')),
      'Nearly there',
    );
    await tap(tester, 'review-send');
    final sent = actions.sent.single;
    expect(sent.questionId, reviewQuestionId);
    expect(sent.comment, 'Nearly there');
    expect(sent.verdicts.map((verdict) => verdict.approved), [true, false]);
    expect(sent.verdicts.last.comment, 'Hair is brown');
    // The middle of the image, whatever its shape on the screen.
    expect(sent.verdicts.last.marks.single.toJson(), {'x': 0.5, 'y': 0.5});
  });

  testWidgets('a tap opens the image full screen among all of the review', (
    tester,
  ) async {
    await pump(tester, reviewQuestionJson());
    await tester.tap(
      find
          .descendant(
            of: find.byKey(const Key('review-image-0')),
            matching: find.byType(InkWell),
          )
          .first,
    );
    await tester.pumpAndSettle();
    expect(find.byType(ImageGalleryScreen), findsOneWidget);
    expect(find.text('Image 1 · run-1.png'), findsOneWidget);
    expect(find.text('2 / 3'), findsOneWidget);
    await tester.tap(
      find.byType(BackButtonIcon).evaluate().isEmpty
          ? find.byType(CloseButtonIcon)
          : find.byType(BackButtonIcon),
    );
    await tester.pumpAndSettle();
    await tap(tester, 'review-reference-$referenceImageId');
    expect(find.text('front.png'), findsOneWidget);
    expect(find.text('1 / 3'), findsOneWidget);
  });

  testWidgets('the draft survives the card leaving the screen', (tester) async {
    await pump(tester, reviewQuestionJson());
    await tap(tester, 'review-reject-0');
    await tester.enterText(
      find.byKey(const Key('review-comment-0')),
      'Too dark',
    );
    await tester.pumpWidget(const SizedBox());
    await pump(tester, reviewQuestionJson());
    expect(find.text('Too dark'), findsOneWidget);
    expect(find.text('Decide on every image first (1 open).'), findsOneWidget);
  });

  testWidgets('approve all, and a failure keeps the draft', (tester) async {
    actions.error = const ApiHttpException(409, 'No connection');
    await pump(tester, reviewQuestionJson(), locale: const Locale('de'));
    await tester.tap(find.text('Alle freigeben'));
    await tester.pumpAndSettle();
    await tap(tester, 'review-send');
    expect(find.text('No connection'), findsOneWidget);
    expect(sendEnabled(tester), isTrue);
  });

  testWidgets('reviewed: verdicts, and approved images go to the reference', (
    tester,
  ) async {
    await pump(
      tester,
      reviewQuestionJson(
        status: 'answered',
        verdicts: [
          {'approved': true, 'comment': '', 'marks': <Object?>[]},
          {
            'approved': false,
            'comment': 'Hair is brown',
            'marks': [
              {'x': 0.5, 'y': 0},
            ],
          },
        ],
      ),
    );
    expect(find.text('Reviewed'), findsOneWidget);
    expect(find.text('Approved'), findsOneWidget);
    expect(find.text('Hair is brown'), findsOneWidget);
    expect(find.byKey(const Key('review-send')), findsNothing);
    expect(find.byKey(const Key('review-to-reference-1')), findsNothing);
    await tap(tester, 'review-to-reference-0');
    expect(actions.added, ['mira:$firstResultId']);
    expect(find.text('Added to "Mira"'), findsOneWidget);
  });

  testWidgets('read-only: images without buttons', (tester) async {
    await pump(tester, reviewQuestionJson(), readOnly: true);
    expect(find.byKey(const Key('review-image-1')), findsOneWidget);
    expect(find.byKey(const Key('review-approve-0')), findsNothing);
    expect(find.byKey(const Key('review-send')), findsNothing);
  });

  test('marks are relative to the image and stay inside it', () {
    final mark = ReviewMark.at(60, 45, 100, 200);
    expect(mark.toJson(), {'x': 0.6, 'y': 0.225});
    expect(ReviewMark.at(500, -3, 100, 50).toJson(), {'x': 1.0, 'y': 0.0});
  });

  test('the client posts the verdicts and the reference image', () async {
    final requests = <http.Request>[];
    final client = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      sessionCookie: 'sess-42',
      httpClient: MockClient((request) async {
        requests.add(request);
        return http.Response(
          jsonEncode(
            request.url.path.endsWith('/review')
                ? messageJson()
                : {
                    'slug': 'mira',
                    'sheet': null,
                    'problem': 'x',
                    'images': <Object?>[],
                    'updatedAt': timestamp,
                  },
          ),
          200,
          headers: {'content-type': 'application/json'},
        );
      }),
    );
    await client.answerReview(
      workspaceId,
      projectId,
      reviewQuestionId,
      verdicts: const [
        ReviewVerdict(
          approved: false,
          comment: 'Hair',
          marks: [ReviewMark(x: 0.5, y: 0.2)],
        ),
      ],
    );
    await client.addReferenceImage(
      workspaceId,
      projectId,
      'mira',
      firstResultId,
    );
    const project = '/api/workspaces/$workspaceId/projects/$projectId';
    expect(requests.map((request) => request.url.path), [
      '$project/questions/$reviewQuestionId/review',
      '$project/references/mira/images',
    ]);
    expect(jsonDecode(requests.first.body), {
      'verdicts': [
        {
          'approved': false,
          'comment': 'Hair',
          'marks': [
            {'x': 0.5, 'y': 0.2},
          ],
        },
      ],
      'comment': '',
    });
    expect(jsonDecode(requests.last.body), {'fileId': firstResultId});
  });
}

class _RecordingReviews implements ReviewActions {
  final Map<String, ReviewDraft> _drafts = {};
  final List<
    ({String questionId, List<ReviewVerdict> verdicts, String comment})
  >
  sent = [];
  final List<String> added = [];
  OrcaException? error;

  @override
  ReviewDraft reviewDraft(String questionId, int images) =>
      _drafts.putIfAbsent(questionId, () => ReviewDraft(images));

  @override
  Future<void> answerReview(
    String questionId, {
    required List<ReviewVerdict> verdicts,
    String comment = '',
  }) async {
    if (error case final error?) {
      throw error;
    }
    sent.add((questionId: questionId, verdicts: verdicts, comment: comment));
  }

  @override
  Future<void> addReferenceImage(String slug, String fileId) async =>
      added.add('$slug:$fileId');
}
