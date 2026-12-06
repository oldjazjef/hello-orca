import 'package:orca_mobile/src/api/models/chat.dart';

/// `@handle` am Wortanfang (nicht in E-Mail-Adressen oder Pfaden). Entspricht `MENTION_PATTERN` in
/// `packages/protocol/src/chat.ts`: `(?<![\w@/.-])@([a-z0-9][a-z0-9-]{0,31})`, ohne Groß-/Kleinschreibung.
final RegExp _mentionPattern = RegExp(
  r'(?<![\w@/.\-])@([a-z0-9][a-z0-9-]{0,31})',
  caseSensitive: false,
);

final RegExp _trailingHyphens = RegExp(r'-+$');

/// Die Handles einer Nachricht, kleingeschrieben, ohne Doppelte, in der Reihenfolge des Auftretens.
///
/// Entspricht `extractMentionHandles` im Protokoll, damit die App dieselben Erwähnungen erkennt wie der Server.
List<String> extractMentionHandles(String body) {
  final handles = <String>[];
  for (final match in _mentionPattern.allMatches(body)) {
    final handle = (match.group(1) ?? '').toLowerCase().replaceAll(
      _trailingHyphens,
      '',
    );
    if (handle.isNotEmpty && !handles.contains(handle)) {
      handles.add(handle);
    }
  }
  return handles;
}

/// Ein laufend getippter `@`-Begriff vor dem Cursor.
class MentionQuery {
  const MentionQuery({
    required this.start,
    required this.end,
    required this.query,
  });

  /// Position des `@`.
  final int start;

  /// Cursorposition am Ende des Begriffs.
  final int end;

  /// Bereits getippter Teil ohne `@`, kleingeschrieben.
  final String query;
}

final RegExp _activeMentionPattern = RegExp(
  r'(?:^|(?<=\s))@([a-z0-9-]{0,32})$',
  caseSensitive: false,
);

/// Der `@`-Begriff direkt vor dem Cursor, sonst `null` (z. B. nach einem Leerzeichen oder mitten in einem Wort).
MentionQuery? activeMentionQuery(String text, int cursor) {
  if (cursor < 0 || cursor > text.length) {
    return null;
  }
  final match = _activeMentionPattern.firstMatch(text.substring(0, cursor));
  if (match == null) {
    return null;
  }
  return MentionQuery(
    start: match.start,
    end: cursor,
    query: (match.group(1) ?? '').toLowerCase(),
  );
}

/// Ersetzt den `@`-Begriff durch `@handle ` und liefert den neuen Text samt Cursorposition.
({String text, int cursor}) applyMentionCandidate(
  String text,
  MentionQuery query,
  String handle,
) {
  final replacement = '@$handle ';
  final updated = text.replaceRange(query.start, query.end, replacement);
  return (text: updated, cursor: query.start + replacement.length);
}

/// Vorschläge zum Begriff: Handles mit dem Präfix zuerst, danach Treffer im Anzeigenamen. Höchstens [limit] Stück.
List<MentionCandidate> filterMentionCandidates(
  List<MentionCandidate> candidates,
  String query, {
  int limit = 6,
}) {
  final normalized = query.toLowerCase();
  final prefixMatches = <MentionCandidate>[];
  final labelMatches = <MentionCandidate>[];
  for (final candidate in candidates) {
    if (candidate.handle.startsWith(normalized)) {
      prefixMatches.add(candidate);
    } else if (candidate.label.toLowerCase().contains(normalized)) {
      labelMatches.add(candidate);
    }
  }
  return [...prefixMatches, ...labelMatches].take(limit).toList();
}
