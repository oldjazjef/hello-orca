import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';

import '../support/localized_app.dart';

/// 1×1 transparent PNG.
final Uint8List _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
);

Future<Uint8List> _load(String _) async => _png;

/// Lets the images decode (real async work), then settles the frames.
Future<void> _settle(WidgetTester tester) async {
  await tester.runAsync(
    () => Future<void>.delayed(const Duration(milliseconds: 50)),
  );
  await tester.pumpAndSettle();
}

String _counter(WidgetTester tester) =>
    tester.widget<Text>(find.byKey(const ValueKey('gallery-counter'))).data!;

void main() {
  test('stepIndex stops at the ends instead of wrapping', () {
    expect(stepIndex(0, 1, 3), 1);
    expect(stepIndex(2, 1, 3), 2);
    expect(stepIndex(0, -1, 3), 0);
    expect(stepIndex(0, 1, 0), 0);
  });

  test('chatGalleryImages lists attachments and image files in order', () {
    final messages = [
      ChatMessage.fromJson(_message('11111111-1111-4111-8111-111111111111')),
      ChatMessage.fromJson(_message('22222222-2222-4222-8222-222222222222')),
    ];
    final images = chatGalleryImages(messages, images: _load, files: _load);
    expect(images.map((image) => image.name), [
      'a-11111111.png',
      'f-11111111.png',
      'a-22222222.png',
      'f-22222222.png',
    ]);
    expect(chatGalleryImages(messages, images: null, files: _load).length, 2);
  });

  testWidgets(
    'opens at the given image and browses with arrows, keys and swipes',
    (tester) async {
      final images = [
        for (final id in ['img-a', 'img-b', 'img-c'])
          GalleryImage(id: id, name: '$id.png', loader: _load),
      ];
      await tester.pumpWidget(
        localizedApp(
          home: Builder(
            builder: (context) => TextButton(
              onPressed: () => openImageGallery(context, images, 1),
              child: const Text('open'),
            ),
          ),
        ),
      );
      await tester.tap(find.text('open'));
      await _settle(tester);
      expect(_counter(tester), '2 / 3');
      expect(find.text('img-b.png'), findsOneWidget);

      await tester.tap(find.byTooltip('Next image'));
      await tester.pumpAndSettle();
      expect(_counter(tester), '3 / 3');

      await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
      await tester.pumpAndSettle();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
      await tester.pumpAndSettle();
      expect(_counter(tester), '1 / 3');

      await tester.fling(find.byType(PageView), const Offset(-400, 0), 1000);
      await tester.pumpAndSettle();
      expect(_counter(tester), '2 / 3');
    },
  );
}

Map<String, Object?> _message(String id) {
  final short = id.substring(0, 8);
  return {
    'id': id,
    'projectId': id,
    'threadId': null,
    'kind': 'human',
    'authorUserId': null,
    'authorName': 'Eme',
    'authorAgentId': null,
    'body': '',
    'mentions': <Object?>[],
    'jobId': null,
    'question': null,
    'planId': null,
    'createdAt': '2026-12-18T10:00:00.000Z',
    'attachments': [
      {
        'id': id,
        'mimeType': 'image/png',
        'fileName': 'a-$short.png',
        'sizeBytes': 1,
      },
    ],
    'files': [
      {
        'fileId': id,
        'path': 'chat/f-$short.png',
        'fileName': 'f-$short.png',
        'mimeType': 'image/png',
        'sizeBytes': 1,
      },
      {
        'fileId': id,
        'path': 'chat/notes.txt',
        'fileName': 'notes.txt',
        'mimeType': 'text/plain',
        'sizeBytes': 1,
      },
    ],
  };
}
