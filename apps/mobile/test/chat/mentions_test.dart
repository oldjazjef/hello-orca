import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/references.dart';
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

  group('context mentions (@ref:, @board:, @file:, @job:)', () {
    final people = [
      candidate('coder', 'Coder', kind: MentionKind.agent),
      candidate('ada', 'Ada Lovelace'),
    ];
    const context = [
      ContextMentionCandidate(
        kind: ContextMentionKind.ref,
        key: 'mira',
        label: 'Mira',
        referenceKind: ReferenceKind.character,
      ),
      ContextMentionCandidate(
        kind: ContextMentionKind.ref,
        key: 'house-style',
        label: 'House style',
        referenceKind: ReferenceKind.style,
      ),
      ContextMentionCandidate(
        kind: ContextMentionKind.board,
        key: 'level-ideas',
        label: 'Level ideas',
        elementCount: 3,
      ),
      ContextMentionCandidate(
        kind: ContextMentionKind.file,
        key: 'drafts/logo.png',
        label: 'logo.png',
      ),
      ContextMentionCandidate(
        kind: ContextMentionKind.file,
        key: 'Ideen/Logo neu.png',
        label: 'Logo neu.png',
      ),
      ContextMentionCandidate(
        kind: ContextMentionKind.job,
        key: '12',
        label: 'Draw the title screen',
        detail: '@coder',
        jobStatus: JobStatus.succeeded,
      ),
      ContextMentionCandidate(
        kind: ContextMentionKind.job,
        key: '7',
        label: 'Mira walking cycle',
        detail: '@coder',
        jobStatus: JobStatus.running,
      ),
    ];
    List<String> tokens(String text) => mentionSuggestions(
      activeMentionQuery(text, text.length)!,
      people,
      context,
    ).map((suggestion) => suggestion.token).toList();

    test('are not taken for people, teams or agents', () {
      expect(
        extractMentionHandles('@coder use @ref:mira, @board:ideas, @job:12'),
        ['coder'],
      );
    });

    test('keep the colon part in the open term', () {
      expect(activeMentionQuery('see @ref:Mi', 11)?.query, 'ref:mi');
      expect(activeMentionQuery('@job:#1', 7)?.query, 'job:#1');
    });

    test('a bare @ lists the categories, then people', () {
      expect(tokens('@'), ['ref:', 'board:', 'file:', 'job:', 'coder', 'ada']);
    });

    test('after the colon only items of that kind', () {
      expect(tokens('@ref:'), ['ref:mira', 'ref:house-style']);
      expect(tokens('@ref:sty'), ['ref:house-style']);
      expect(tokens('@board:'), ['board:level-ideas']);
      expect(tokens('@job:#1'), ['job:12']);
      expect(tokens('@job:walk'), ['job:7']);
      expect(tokens('@team:'), isEmpty);
    });

    test('files by any part of the path, paths with spaces quoted', () {
      expect(tokens('@file:drafts/'), ['file:drafts/logo.png']);
      expect(tokens('@file:logo'), [
        'file:drafts/logo.png',
        'file:"Ideen/Logo neu.png"',
      ]);
      expect(tokens('@file:"ideen/logo n'), ['file:"Ideen/Logo neu.png"']);
      expect(activeMentionQuery('@file:drafts/logo.png ', 22), isNull);
    });

    test('from two letters also matching items without the category', () {
      expect(tokens('@mi'), ['ref:mira', 'job:7']);
      expect(tokens('@j'), ['job:']);
    });

    test('a category is inserted without a space, an item with one', () {
      final open = activeMentionQuery('see @re', 7)!;
      final category = applyMentionSuggestion(
        'see @re',
        open,
        const CategorySuggestion(ContextMentionKind.ref),
      );
      expect(category.text, 'see @ref:');
      expect(category.cursor, 9);
      final item = applyMentionSuggestion(
        'see @ref:mi',
        activeMentionQuery('see @ref:mi', 11)!,
        ContextSuggestion(context.first),
      );
      expect(item.text, 'see @ref:mira ');
      expect(item.cursor, 14);
    });

    test('parse from the server, also without the newer fields', () {
      final parsed = ContextMentionCandidate.fromJson({
        'kind': 'job',
        'key': '12',
        'label': 'Draw',
        'detail': '@coder',
        'referenceKind': null,
        'elementCount': null,
        'jobStatus': 'running',
      });
      expect(parsed.token, 'job:12');
      expect(parsed.jobStatus, JobStatus.running);
      expect(
        ContextMentionCandidate.fromJson({
          'kind': 'board',
          'key': 'b',
          'label': 'B',
          'detail': null,
        }).elementCount,
        isNull,
      );
    });
  });
}
