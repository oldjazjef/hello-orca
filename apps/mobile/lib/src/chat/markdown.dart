// Markdown for texts of agents and humans in the chat, without HTML (like `markdown.ts` of the web app): the parser yields
// blocks and text parts, `RichBody` renders them. Text stays text, links only with http(s).

/// Kind of a text part within a line.
/// `job` is a reference to a job by number (`#12`, `@job:12`); [InlinePart.jobNumber] holds the number.
enum InlineStyle { plain, strong, em, code, link, mention, job }

/// A piece of text within a line. `href` is set only for links.
class InlinePart {
  const InlinePart(this.text, this.style, {this.href, this.jobNumber});

  final String text;
  final InlineStyle style;
  final String? href;
  final int? jobNumber;

  @override
  bool operator ==(Object other) =>
      other is InlinePart &&
      other.text == text &&
      other.style == style &&
      other.href == href &&
      other.jobNumber == jobNumber;

  @override
  int get hashCode => Object.hash(text, style, href, jobNumber);

  @override
  String toString() =>
      'InlinePart($text, ${style.name}${href == null ? '' : ', $href'}${jobNumber == null ? '' : ', #$jobNumber'})';
}

typedef InlineLine = List<InlinePart>;

/// Ein Block eines Texts.
sealed class RichBlock {
  const RichBlock();
}

class ParagraphBlock extends RichBlock {
  const ParagraphBlock(this.lines);
  final List<InlineLine> lines;
}

class HeadingBlock extends RichBlock {
  const HeadingBlock(this.parts);
  final InlineLine parts;
}

class ListBlock extends RichBlock {
  const ListBlock({
    required this.ordered,
    required this.start,
    required this.items,
  });
  final bool ordered;
  final int start;
  final List<InlineLine> items;
}

class CodeBlock extends RichBlock {
  const CodeBlock({required this.language, required this.text});
  final String language;
  final String text;
}

class QuoteBlock extends RichBlock {
  const QuoteBlock(this.lines);
  final List<InlineLine> lines;
}

class TableBlock extends RichBlock {
  const TableBlock({required this.header, required this.rows});
  final List<InlineLine> header;
  final List<List<InlineLine>> rows;
}

class RuleBlock extends RichBlock {
  const RuleBlock();
}

final RegExp _bullet = RegExp(r'^\s*[-*•+]\s+(.*)$');
final RegExp _numbered = RegExp(r'^\s*(\d+)[.)]\s+(.*)$');
final RegExp _heading = RegExp(r'^\s*#{1,6}\s+(.*)$');
final RegExp _fence = RegExp(r'^\s*(```|~~~)\s*([\w+#.-]*)');
final RegExp _quote = RegExp(r'^\s*>\s?(.*)$');
final RegExp _rule = RegExp(r'^\s*([-*_])(\s*\1){2,}\s*$');
final RegExp _tableRow = RegExp(r'^\s*\|.*\|\s*$');
final RegExp _tableDivider = RegExp(
  r'^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*(:?-{3,}:?\s*)?\|?\s*$',
);

List<InlineLine> _tableCells(String line) {
  var trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.substring(1);
  }
  if (trimmed.endsWith('|')) {
    trimmed = trimmed.substring(0, trimmed.length - 1);
  }
  return [for (final cell in trimmed.split('|')) inlineParts(cell.trim())];
}

/// Splits a text into blocks. Unknown content stays as a paragraph.
List<RichBlock> richBlocks(String text) {
  final blocks = <RichBlock>[];
  final lines = text.replaceAll(RegExp(r'\r\n?'), '\n').split('\n');
  var paragraph = <InlineLine>[];
  var quote = <InlineLine>[];
  ({bool ordered, int start, List<InlineLine> items})? list;

  void flush() {
    if (paragraph.isNotEmpty) {
      blocks.add(ParagraphBlock(paragraph));
      paragraph = <InlineLine>[];
    }
    if (quote.isNotEmpty) {
      blocks.add(QuoteBlock(quote));
      quote = <InlineLine>[];
    }
    final open = list;
    if (open != null) {
      blocks.add(
        ListBlock(ordered: open.ordered, start: open.start, items: open.items),
      );
      list = null;
    }
  }

  String at(int index) => index < lines.length ? lines[index] : '';

  for (var index = 0; index < lines.length; index++) {
    final line = lines[index];
    final fence = _fence.firstMatch(line);
    if (fence != null) {
      flush();
      final marker = fence.group(1) ?? '```';
      final code = <String>[];
      index++;
      while (index < lines.length && !lines[index].trim().startsWith(marker)) {
        code.add(lines[index]);
        index++;
      }
      blocks.add(
        CodeBlock(
          language: (fence.group(2) ?? '').toLowerCase(),
          text: code.join('\n'),
        ),
      );
      continue;
    }
    if (line.trim().isEmpty) {
      flush();
      continue;
    }
    if (_tableRow.hasMatch(line) && _tableDivider.hasMatch(at(index + 1))) {
      flush();
      final header = _tableCells(line);
      final rows = <List<InlineLine>>[];
      index += 2;
      while (index < lines.length && _tableRow.hasMatch(lines[index])) {
        rows.add(_tableCells(lines[index]));
        index++;
      }
      index--;
      blocks.add(TableBlock(header: header, rows: rows));
      continue;
    }
    if (_rule.hasMatch(line)) {
      flush();
      blocks.add(const RuleBlock());
      continue;
    }
    final heading = _heading.firstMatch(line);
    if (heading != null) {
      flush();
      blocks.add(HeadingBlock(inlineParts(heading.group(1) ?? '')));
      continue;
    }
    final quoted = _quote.firstMatch(line);
    if (quoted != null) {
      if (paragraph.isNotEmpty || list != null) {
        flush();
      }
      quote.add(inlineParts(quoted.group(1) ?? ''));
      continue;
    }
    final bullet = _bullet.firstMatch(line);
    final numbered = bullet == null ? _numbered.firstMatch(line) : null;
    if (bullet != null || numbered != null) {
      final ordered = numbered != null;
      final current = list;
      if (paragraph.isNotEmpty ||
          quote.isNotEmpty ||
          (current != null && current.ordered != ordered)) {
        flush();
      }
      final open = list ??= (
        ordered: ordered,
        start: numbered == null ? 1 : int.parse(numbered.group(1)!),
        items: <InlineLine>[],
      );
      open.items.add(
        inlineParts(
          (numbered == null ? bullet?.group(1) : numbered.group(2)) ?? '',
        ),
      );
      continue;
    }
    if (list != null || quote.isNotEmpty) {
      flush();
    }
    paragraph.add(inlineParts(line));
  }
  flush();
  return blocks;
}

final RegExp _inline = RegExp(
  r'`([^`]+)`'
  r'|\[([^\]]+)\]\((https?://[^\s)]+)\)'
  r'''|(https?://[^\s<>]+[^\s<>.,;:!?)»"'])'''
  r'|\*\*(.+?)\*\*'
  r'|__(.+?)__'
  r'|(?<![\w*])\*(?!\s)([^*]+?)\*(?![\w*])'
  r'|(?<=^|[\s(])(@[a-zA-Z0-9-]+(?::#?[a-zA-Z0-9-]+)?)'
  r'|(?<=^|[\s(\[,;/])#(\d{1,7})(?![\w-])',
);

final RegExp _jobMention = RegExp(r'^@job:#?(\d{1,7})$');

/// Splits a line into text, **bold**, *italic*, `code`, links ([text](https://…) and bare URLs) and @mentions.
/// Unclosed markers stay text.
InlineLine inlineParts(String line) {
  final parts = <InlinePart>[];
  var last = 0;
  for (final match in _inline.allMatches(line)) {
    if (match.start > last) {
      parts.add(
        InlinePart(line.substring(last, match.start), InlineStyle.plain),
      );
    }
    final code = match.group(1);
    final label = match.group(2);
    final labelHref = match.group(3);
    final url = match.group(4);
    final strong = match.group(5) ?? match.group(6);
    final em = match.group(7);
    if (code != null) {
      parts.add(InlinePart(code, InlineStyle.code));
    } else if (label != null && labelHref != null) {
      parts.add(InlinePart(label, InlineStyle.link, href: labelHref));
    } else if (url != null) {
      parts.add(InlinePart(url, InlineStyle.link, href: url));
    } else if (strong != null) {
      parts.add(InlinePart(strong, InlineStyle.strong));
    } else if (em != null) {
      parts.add(InlinePart(em, InlineStyle.em));
    } else if (match.group(9) case final number?) {
      parts.add(
        InlinePart('#$number', InlineStyle.job, jobNumber: int.parse(number)),
      );
    } else {
      final mention = match.group(8) ?? '';
      final job = _jobMention.firstMatch(mention)?.group(1);
      parts.add(
        job == null
            ? InlinePart(mention, InlineStyle.mention)
            : InlinePart(mention, InlineStyle.job, jobNumber: int.parse(job)),
      );
    }
    last = match.end;
  }
  if (last < line.length) {
    parts.add(InlinePart(line.substring(last), InlineStyle.plain));
  }
  return parts;
}

/// Kind of a highlighted piece of code.
enum CodeTokenKind {
  plain,
  comment,
  string,
  keyword,
  number,
  added,
  removed,
  meta,
}

typedef CodeToken = ({String text, CodeTokenKind kind});

final Set<String> _keywords =
    ('abstract as async await break case catch class const continue def default delete do elif else enum export '
            'extends false finally fn for from function if implements import in interface is let match new None null '
            'pub readonly return self static struct super switch this throw true try type typeof undefined use var void '
            'while with yield True False')
        .split(' ')
        .toSet();
final Set<String> _shellKeywords = 'if then else elif fi case esac for in do done while until function return export local set echo cd sudo'
    .split(' ')
    .toSet();
const Set<String> _shells = {
  'sh',
  'bash',
  'shell',
  'zsh',
  'console',
  'ps1',
  'powershell',
};
const Set<String> _hashComments = {
  'sh', 'bash', 'shell', 'zsh', 'console', 'py', 'python', 'yaml', 'yml', //
  'toml', 'rb', 'ruby', 'dockerfile', 'ps1', 'powershell', 'ini', 'conf',
};

final RegExp _codeTokens = RegExp(
  r'(//[^\n]*|/\*[\s\S]*?\*/)'
  r'''|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)'''
  r'|\b(\d[\d_]*(?:\.\d+)?)\b'
  r'|\b([A-Za-z_]\w*)\b',
);
final RegExp _hashCodeTokens = RegExp(
  r'(#[^\n]*)'
  r'''|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')'''
  r'|\b(\d[\d_]*(?:\.\d+)?)\b'
  r'|\b([A-Za-z_]\w*)\b',
);

/// Highlights code simply: comments, strings, numbers and keywords; diffs line by line.
List<CodeToken> codeTokens(String text, String language) {
  if (language == 'diff' || language == 'patch') {
    final lines = text.split('\n');
    return [
      for (var index = 0; index < lines.length; index++)
        (
          text: lines[index] + (index < lines.length - 1 ? '\n' : ''),
          kind: lines[index].startsWith('+')
              ? CodeTokenKind.added
              : lines[index].startsWith('-')
              ? CodeTokenKind.removed
              : lines[index].startsWith('@@')
              ? CodeTokenKind.meta
              : CodeTokenKind.plain,
        ),
    ];
  }
  final pattern = _hashComments.contains(language)
      ? _hashCodeTokens
      : _codeTokens;
  final keywords = _shells.contains(language) ? _shellKeywords : _keywords;
  final tokens = <CodeToken>[];
  void push(String value, CodeTokenKind kind) {
    if (value.isEmpty) {
      return;
    }
    if (tokens.isNotEmpty && tokens.last.kind == kind) {
      tokens[tokens.length - 1] = (text: tokens.last.text + value, kind: kind);
    } else {
      tokens.add((text: value, kind: kind));
    }
  }

  var last = 0;
  for (final match in pattern.allMatches(text)) {
    if (match.start > last) {
      push(text.substring(last, match.start), CodeTokenKind.plain);
    }
    final whole = match.group(0)!;
    final word = match.group(4);
    if (match.group(1) != null) {
      push(whole, CodeTokenKind.comment);
    } else if (match.group(2) != null) {
      push(whole, CodeTokenKind.string);
    } else if (match.group(3) != null) {
      push(whole, CodeTokenKind.number);
    } else {
      push(
        whole,
        word != null && keywords.contains(word)
            ? CodeTokenKind.keyword
            : CodeTokenKind.plain,
      );
    }
    last = match.end;
  }
  if (last < text.length) {
    push(text.substring(last), CodeTokenKind.plain);
  }
  return tokens;
}
