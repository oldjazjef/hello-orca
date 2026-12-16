import 'package:orca_mobile/src/api/models/chat.dart';

/// `@handle` at the start of a word (not in email addresses or paths). Corresponds to `MENTION_PATTERN` in
/// `packages/protocol/src/chat.ts`: `(?<![\w@/.-])@([a-z0-9][a-z0-9-]{0,31})`, case-insensitive.
final RegExp _mentionPattern = RegExp(
  r'(?<![\w@/.\-])@([a-z0-9][a-z0-9-]{0,31})',
  caseSensitive: false,
);

final RegExp _trailingHyphens = RegExp(r'-+$');

/// The handles of a message, lowercase, without duplicates, in order of appearance.
///
/// Corresponds to `extractMentionHandles` in the protocol so the app recognizes the same mentions as the server.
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

/// An `@` term being typed in front of the cursor.
class MentionQuery {
  const MentionQuery({
    required this.start,
    required this.end,
    required this.query,
  });

  /// Position of the `@`.
  final int start;

  /// Cursor position at the end of the term.
  final int end;

  /// The part typed so far without `@`, lowercase.
  final String query;
}

final RegExp _activeMentionPattern = RegExp(
  r'(?:^|(?<=\s))@([a-z0-9-]{0,32})$',
  caseSensitive: false,
);

/// The `@` term directly before the cursor, otherwise `null` (e.g. after a space or in the middle of a word).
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

/// Replaces the `@` term with `@handle ` and returns the new text with the cursor position.
({String text, int cursor}) applyMentionCandidate(
  String text,
  MentionQuery query,
  String handle,
) {
  final replacement = '@$handle ';
  final updated = text.replaceRange(query.start, query.end, replacement);
  return (text: updated, cursor: query.start + replacement.length);
}

/// Suggestions for the term: handles with the prefix first, then matches in the display name. At most [limit] entries.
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
