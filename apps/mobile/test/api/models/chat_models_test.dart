import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('ChatMessage.fromJson', () {
    test('reads a message of every kind', () {
      for (final kind in ['human', 'agent', 'job_status', 'system']) {
        final message = ChatMessage.fromJson(messageJson(kind: kind));
        expect(message.kind.wire, kind);
        expect(message.mentions.single.handle, 'code');
        expect(message.createdAt.isUtc, isTrue);
      }
    });

    test('reads thread, job, plan and question', () {
      final message = ChatMessage.fromJson(
        messageJson(
          kind: 'agent',
          threadIdValue: threadId,
          jobIdValue: jobId,
          planIdValue: planId,
          question: {'status': 'pending', 'answerMessageId': null},
        ),
      );
      expect(message.threadId, threadId);
      expect(message.jobId, jobId);
      expect(message.planId, planId);
      expect(message.question?.status, QuestionStatus.pending);
      expect(message.question?.answerMessageId, isNull);
    });

    test('reads images of a message', () {
      final message = ChatMessage.fromJson(
        messageJson(kind: 'agent', attachments: [attachmentJson()]),
      );
      final image = message.attachments.single;
      expect(image.id, attachmentId);
      expect(image.mimeType, ImageMimeType.png);
      expect(image.fileName, 'screenshot.png');
      expect(image.sizeBytes, 1234);
    });

    test('rejects image types other than PNG, JPEG, GIF and WebP (no SVG)', () {
      expect(
        () => ChatMessage.fromJson(
          messageJson(attachments: [attachmentJson(mimeType: 'image/svg+xml')]),
        ),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('reads images from job threads', () {
      final images = ThreadImageListResponse.fromJson({
        'images': [
          {
            'threadId': threadId,
            'messageId': messageId,
            'attachment': attachmentJson(mimeType: 'image/webp'),
          },
        ],
      }).images;
      expect(images.single.threadId, threadId);
      expect(images.single.attachment.mimeType, ImageMimeType.webp);
    });

    test('lehnt unbekannte Nachrichtentypen ab', () {
      expect(
        () => ChatMessage.fromJson(messageJson(kind: 'bot')),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('rejects timestamps without the UTC marker (Zod: Z only)', () {
      final json = messageJson()..['createdAt'] = '2026-01-02T03:04:05+01:00';
      expect(
        () => ChatMessage.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lehnt fehlende Pflichtfelder ab', () {
      final json = messageJson()..remove('mentions');
      expect(
        () => ChatMessage.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('marks only the main-chat copy of a settled question', () {
      ChatMessage withQuestion(String status, {required bool mirror}) =>
          ChatMessage.fromJson(
            messageJson(
              kind: 'agent',
              jobIdValue: jobId,
              question: {
                'status': status,
                'answerMessageId': null,
                'mirror': mirror,
              },
            ),
          );
      expect(
        withQuestion('pending', mirror: true).isSettledQuestionCopy,
        isFalse,
      );
      expect(
        withQuestion('answered', mirror: true).isSettledQuestionCopy,
        isTrue,
      );
      expect(
        withQuestion('closed', mirror: true).isSettledQuestionCopy,
        isTrue,
      );
      expect(
        withQuestion('answered', mirror: false).isSettledQuestionCopy,
        isFalse,
      );
      expect(
        ChatMessage.fromJson(messageJson(kind: 'human')).isSettledQuestionCopy,
        isFalse,
      );
    });

    test('rejects a question with an unknown status', () {
      final json = messageJson(
        question: {'status': 'offen', 'answerMessageId': null},
      );
      expect(
        () => ChatMessage.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('rejects a mention with a foreign type', () {
      final json = messageJson()
        ..['mentions'] = [
          {'kind': 'robot', 'id': userId, 'handle': 'x'},
        ];
      expect(
        () => ChatMessage.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  group('ChatMessageListResponse', () {
    test('reads messages and the cursor', () {
      final response = ChatMessageListResponse.fromJson({
        'messages': [messageJson()],
        'nextCursor': '42',
      });
      expect(response.messages, hasLength(1));
      expect(response.nextCursor, '42');
    });

    test('allows null as the cursor at the end', () {
      final response = ChatMessageListResponse.fromJson({
        'messages': <Object?>[],
        'nextCursor': null,
      });
      expect(response.nextCursor, isNull);
    });

    test('rejects a missing cursor key', () {
      expect(
        () => ChatMessageListResponse.fromJson({'messages': <Object?>[]}),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  group('MentionCandidate and MentionCandidateListResponse', () {
    test('reads suggestions with optional detail', () {
      final response = MentionCandidateListResponse.fromJson({
        'candidates': [
          {'kind': 'team', 'handle': 'code', 'label': 'Code', 'detail': null},
          {
            'kind': 'agent',
            'handle': 'claude',
            'label': 'Claude',
            'detail': 'Capability claude',
          },
        ],
      });
      expect(response.candidates.map((c) => c.kind), [
        MentionKind.team,
        MentionKind.agent,
      ]);
      expect(response.candidates.last.detail, 'Capability claude');
    });

    test('rejects a suggestion with a missing label', () {
      expect(
        () => MentionCandidateListResponse.fromJson({
          'candidates': [
            {'kind': 'user', 'handle': 'anna', 'detail': null},
          ],
        }),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  test('PostMessageRequest serializes body and thread', () {
    expect(
      const PostMessageRequest(body: 'Hello', threadId: threadId).toJson(),
      {'body': 'Hello', 'threadId': threadId, 'fileIds': <String>[]},
    );
    expect(const PostMessageRequest(body: 'Hello').toJson(), {
      'body': 'Hello',
      'threadId': null,
      'fileIds': <String>[],
    });
  });
}
