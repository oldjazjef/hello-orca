import 'package:orca_mobile/src/api/models/chat.dart';

/// `@handle` at the start of a word (not in email addresses or paths). Corresponds to `MENTION_PATTERN` in
/// `packages/protocol/src/chat.ts`: `(?<![\w@/.-])@([a-z0-9][a-z0-9-]{0,31})(?![a-z0-9-]*:)`, case-insensitive. A
/// handle followed by `:` is a context mention (`@ref:mira`), not a person, team or agent.
final RegExp _mentionPattern = RegExp(
  r'(?<![\w@/.\-])@([a-z0-9][a-z0-9-]{0,31})(?![a-z0-9\-]*:)',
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

/// Also matches a context mention being typed: `@ref:mi`, `@board:`, `@job:#1`, `@file:drafts/lo`,
/// `@file:"my dra`.
final RegExp _activeMentionPattern = RegExp(
  r'(?:^|(?<=\s))@([a-z0-9-]{0,32}(?::#?[a-z0-9-]{0,80})?|file:(?:"[^"\n]*|[^\s"]*))$',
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

// ---------------------------------------------------------------- Context mentions (@ref:, @board:, @file:, @job:)

/// One entry of the suggestion list: a person/team/agent, a category (`@ref:` …) or a reference, board, file or job.
sealed class MentionSuggestion {
  const MentionSuggestion();

  /// What is inserted after the `@`.
  String get token;
}

/// A person, team or agent.
class PersonSuggestion extends MentionSuggestion {
  const PersonSuggestion(this.candidate);

  final MentionCandidate candidate;

  @override
  String get token => candidate.handle;
}

/// A category: inserts `@ref:` (no space) so that the list shows its entries next.
class CategorySuggestion extends MentionSuggestion {
  const CategorySuggestion(this.kind);

  final ContextMentionKind kind;

  @override
  String get token => '${kind.wire}:';
}

/// A reference, board, file or job.
class ContextSuggestion extends MentionSuggestion {
  const ContextSuggestion(this.candidate);

  final ContextMentionCandidate candidate;

  @override
  String get token => candidate.token;
}

/// References, boards, files or jobs (of [kind], or all) that match [query]: key prefix first, then matches in key or name.
List<ContextMentionCandidate> filterContextCandidates(
  List<ContextMentionCandidate> candidates,
  ContextMentionKind? kind,
  String query, {
  int limit = 8,
}) {
  final needle = query.toLowerCase().replaceFirst(RegExp('^[#"]'), '');
  final prefix = <ContextMentionCandidate>[];
  final contains = <ContextMentionCandidate>[];
  for (final candidate in candidates) {
    if (kind != null && candidate.kind != kind) {
      continue;
    }
    final key = candidate.key.toLowerCase();
    if (needle.isEmpty || key.startsWith(needle)) {
      prefix.add(candidate);
    } else if (key.contains(needle) ||
        candidate.label.toLowerCase().contains(needle)) {
      contains.add(candidate);
    }
  }
  return [...prefix, ...contains].take(limit).toList();
}

/// The suggestions for an open `@…` (like `suggestionsFor` in the web app):
/// `@ref:mi` lists only references (also `@board:`, `@file:`, `@job:`); `@` lists the categories with entries, then people, teams
/// and agents; `@mi` also lists matching categories and, from two letters, matching references, boards and jobs.
List<MentionSuggestion> mentionSuggestions(
  MentionQuery query,
  List<MentionCandidate> candidates,
  List<ContextMentionCandidate> context,
) {
  final colon = query.query.indexOf(':');
  if (colon != -1) {
    final prefix = query.query.substring(0, colon);
    final kind = ContextMentionKind.values
        .where((entry) => entry.wire == prefix)
        .firstOrNull;
    if (kind == null) {
      return const <MentionSuggestion>[];
    }
    return [
      for (final candidate in filterContextCandidates(
        context,
        kind,
        query.query.substring(colon + 1),
      ))
        ContextSuggestion(candidate),
    ];
  }
  final text = query.query;
  final people = [
    for (final candidate in filterMentionCandidates(
      candidates,
      text,
      limit: text.isEmpty ? 4 : 6,
    ))
      PersonSuggestion(candidate),
  ];
  final categories = [
    for (final kind in ContextMentionKind.values)
      if (kind.wire.startsWith(text) &&
          context.any((candidate) => candidate.kind == kind))
        CategorySuggestion(kind),
  ];
  final items = [
    if (text.length >= 2)
      for (final candidate in filterContextCandidates(
        context,
        null,
        text,
        limit: 4,
      ))
        ContextSuggestion(candidate),
  ];
  // On the small screen the list shows about four rows: for a bare `@` the categories come first so they are seen.
  return text.isEmpty
      ? [...categories, ...people]
      : [...people, ...categories, ...items];
}

/// Replaces the `@` term with the suggestion; a category leaves the cursor right after the colon (no space).
({String text, int cursor}) applyMentionSuggestion(
  String text,
  MentionQuery query,
  MentionSuggestion suggestion,
) {
  if (suggestion is! CategorySuggestion) {
    return applyMentionCandidate(text, query, suggestion.token);
  }
  final replacement = '@${suggestion.token}';
  final updated = text.replaceRange(query.start, query.end, replacement);
  return (text: updated, cursor: query.start + replacement.length);
}
