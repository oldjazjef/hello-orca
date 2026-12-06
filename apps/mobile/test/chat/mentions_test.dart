import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/mentions.dart';

MentionCandidate candidate(
  String handle,
  String label, {
  MentionKind kind = MentionKind.user,
}) => MentionCandidate(kind: kind, handle: handle, label: label, detail: null);

void main() {
  group('extractMentionHandles (wie packages/protocol chat.ts)', () {
    test(
      'findet Handles am Wortanfang, kleingeschrieben und ohne Doppelte',
      () {
        expect(extractMentionHandles('@Code und @code, dann @anna-b'), [
          'code',
          'anna-b',
        ]);
      },
    );

    test(
      'ignoriert E-Mail-Adressen, Pfade und Mentions mit vorangehendem Zeichen',
      () {
        expect(
          extractMentionHandles('mail an anna@example.org und /tmp/@code/x'),
          isEmpty,
        );
        expect(extractMentionHandles('x.@code und -@code'), isEmpty);
      },
    );

    test('entfernt abschliessende Bindestriche und erkennt Mentions am Zeilenanfang', () {
      expect(extractMentionHandles('@code-\nhallo'), ['code']);
      expect(extractMentionHandles('@koordinator'), ['koordinator']);
    });

    test('begrenzt das Handle auf 32 Zeichen', () {
      final long = 'a' * 40;
      expect(extractMentionHandles('@$long'), ['a' * 32]);
    });

    test('leere Nachricht ergibt keine Handles', () {
      expect(extractMentionHandles(''), isEmpty);
    });
  });

  group('activeMentionQuery', () {
    test('erkennt den @-Begriff direkt vor dem Cursor', () {
      final query = activeMentionQuery('Hallo @co', 9);
      expect(query, isNotNull);
      expect(query!.start, 6);
      expect(query.end, 9);
      expect(query.query, 'co');
    });

    test('ist auch ohne Eingabe nach dem @ aktiv', () {
      expect(activeMentionQuery('@', 1)?.query, '');
    });

    test(
      'ist nicht aktiv nach einem Leerzeichen oder mitten in E-Mail-Adressen',
      () {
        expect(activeMentionQuery('Hallo @co ', 10), isNull);
        expect(activeMentionQuery('anna@exa', 8), isNull);
      },
    );

    test('lehnt ungültige Cursor ab', () {
      expect(activeMentionQuery('@a', -1), isNull);
      expect(activeMentionQuery('@a', 5), isNull);
    });
  });

  test(
    'applyMentionCandidate ersetzt den Begriff durch @handle mit Leerzeichen',
    () {
      final query = activeMentionQuery('Hallo @co weiter', 9)!;
      final result = applyMentionCandidate('Hallo @co weiter', query, 'code');
      expect(result.text, 'Hallo @code  weiter');
      expect(result.cursor, 12);
    },
  );

  test('filterMentionCandidates: Präfix vor Treffer im Namen, begrenzt', () {
    final all = [
      candidate('anna', 'Anna Müller'),
      candidate('code', 'Code-Team', kind: MentionKind.team),
      candidate('koordinator', 'Koordinator', kind: MentionKind.agent),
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
