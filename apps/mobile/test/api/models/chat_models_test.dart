import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../../support/fixtures.dart';

void main() {
  group('ChatMessage.fromJson', () {
    test('liest eine Nachricht aller Typen', () {
      for (final kind in ['human', 'agent', 'job_status', 'system']) {
        final message = ChatMessage.fromJson(messageJson(kind: kind));
        expect(message.kind.wire, kind);
        expect(message.mentions.single.handle, 'code');
        expect(message.createdAt.isUtc, isTrue);
      }
    });

    test('liest Thread, Job, Plan und Frage', () {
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

    test('liest Bilder einer Nachricht', () {
      final message = ChatMessage.fromJson(
        messageJson(kind: 'agent', attachments: [attachmentJson()]),
      );
      final image = message.attachments.single;
      expect(image.id, attachmentId);
      expect(image.mimeType, ImageMimeType.png);
      expect(image.fileName, 'screenshot.png');
      expect(image.sizeBytes, 1234);
    });

    test('lehnt Bildtypen ausser PNG, JPEG, GIF und WebP ab (kein SVG)', () {
      expect(
        () => ChatMessage.fromJson(
          messageJson(attachments: [attachmentJson(mimeType: 'image/svg+xml')]),
        ),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('liest Bilder aus Job-Threads', () {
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

    test('lehnt Zeitstempel ohne UTC-Zeichen ab (Zod: nur Z)', () {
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

    test('lehnt eine Frage mit unbekanntem Status ab', () {
      final json = messageJson(
        question: {'status': 'offen', 'answerMessageId': null},
      );
      expect(
        () => ChatMessage.fromJson(json),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('lehnt eine Erwähnung mit fremdem Typ ab', () {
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
    test('liest Nachrichten und den Cursor', () {
      final response = ChatMessageListResponse.fromJson({
        'messages': [messageJson()],
        'nextCursor': '42',
      });
      expect(response.messages, hasLength(1));
      expect(response.nextCursor, '42');
    });

    test('erlaubt null als Cursor am Ende', () {
      final response = ChatMessageListResponse.fromJson({
        'messages': <Object?>[],
        'nextCursor': null,
      });
      expect(response.nextCursor, isNull);
    });

    test('lehnt fehlenden Cursor-Schlüssel ab', () {
      expect(
        () => ChatMessageListResponse.fromJson({'messages': <Object?>[]}),
        throwsA(isA<ApiFormatException>()),
      );
    });
  });

  group('MentionCandidate und MentionCandidateListResponse', () {
    test('liest Vorschläge mit optionalem Detail', () {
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

    test('lehnt einen Vorschlag mit fehlendem label ab', () {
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

  test('PostMessageRequest serialisiert Body und Thread', () {
    expect(
      const PostMessageRequest(body: 'Hallo', threadId: threadId).toJson(),
      {'body': 'Hallo', 'threadId': threadId, 'fileIds': <String>[]},
    );
    expect(const PostMessageRequest(body: 'Hallo').toJson(), {
      'body': 'Hallo',
      'threadId': null,
      'fileIds': <String>[],
    });
  });
}
