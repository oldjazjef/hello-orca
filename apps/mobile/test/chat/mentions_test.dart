import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/mentions.dart';

MentionCandidate candidate(
  String handle,
  String label, {
  MentionKind kind = MentionKind.user,
}) => MentionCandidate(kind: kind, handle: handle, label: label, detail: null);

void main() {
  group('extractMentionHandles (like packages/protocol chat.ts)', () {
    test(
      'finds handles at the start of a word, lowercase and without duplicates',
      () {
        expect(extractMentionHandles('@Code and @code, then @anna-b'), [
          'code',
          'anna-b',
        ]);
      },
    );

    test(
      'ignores email addresses, paths and mentions with a preceding character',
      () {
        expect(
          extractMentionHandles('mail to anna@example.org and /tmp/@code/x'),
          isEmpty,
        );
        expect(extractMentionHandles('x.@code and -@code'), isEmpty);
      },
    );

    test(
      'strips trailing hyphens and recognizes mentions at the start of a line',
      () {
        expect(extractMentionHandles('@code-\nhello'), ['code']);
        expect(extractMentionHandles('@koordinator'), ['koordinator']);
      },
    );

    test('limits the handle to 32 characters', () {
      final long = 'a' * 40;
      expect(extractMentionHandles('@$long'), ['a' * 32]);
    });

    test('an empty message yields no handles', () {
      expect(extractMentionHandles(''), isEmpty);
    });
  });

  group('activeMentionQuery', () {
    test('recognizes the @ term directly before the cursor', () {
      final query = activeMentionQuery('Hello @co', 9);
      expect(query, isNotNull);
      expect(query!.start, 6);
      expect(query.end, 9);
      expect(query.query, 'co');
    });

    test('is also active without input after the @', () {
      expect(activeMentionQuery('@', 1)?.query, '');
    });

    test('is not active after a space or in the middle of email addresses', () {
      expect(activeMentionQuery('Hello @co ', 10), isNull);
      expect(activeMentionQuery('anna@exa', 8), isNull);
    });

    test('rejects invalid cursors', () {
      expect(activeMentionQuery('@a', -1), isNull);
      expect(activeMentionQuery('@a', 5), isNull);
    });
  });

  test('applyMentionCandidate replaces the term with @handle plus a space', () {
    final query = activeMentionQuery('Hello @co there', 9)!;
    final result = applyMentionCandidate('Hello @co there', query, 'code');
    expect(result.text, 'Hello @code  there');
    expect(result.cursor, 12);
  });

  test('filterMentionCandidates: prefix before match in the name, limited', () {
    final all = [
      candidate('anna', 'Anna Miller'),
      candidate('code', 'Code-Team', kind: MentionKind.team),
      candidate('koordinator', 'Coordinator', kind: MentionKind.agent),
      candidate('bert', 'Annette Bert'),
    ];
    expect(filterMentionCandidates(all, 'an').map((c) => c.handle), [
      'anna',
      'bert',
    ]);
    expect(filterMentionCandidates(all, 'ko').map((c) => c.handle), [
      'koordinator',
    ]);
    expect(filterMentionCandidates(all, '', limit: 2), hasLength(2));
  });
}
