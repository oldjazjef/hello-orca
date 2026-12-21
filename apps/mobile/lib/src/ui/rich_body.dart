import 'package:flutter/gestures.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/chat/markdown.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:url_launcher/url_launcher.dart';

/// Opens a link in the device's browser.
typedef LinkOpener = Future<void> Function(Uri uri);

Future<void> _openExternal(Uri uri) async {
  await launchUrl(uri, mode: LaunchMode.externalApplication);
}

/// Makes job references (`#12`, `@job:12`) in [RichBody] below it tappable: [open] shows that job's thread.
class JobLinks extends InheritedWidget {
  const JobLinks({
    required this.has,
    required this.open,
    required super.child,
    super.key,
  });

  /// Whether a job with this number exists in the project (other numbers stay plain text).
  final bool Function(int number) has;
  final void Function(int number) open;

  static JobLinks? maybeOf(BuildContext context) =>
      context.getInheritedWidgetOfExactType<JobLinks>();

  @override
  bool updateShouldNotify(JobLinks oldWidget) => false;
}

/// Message text with Markdown like in the web app: paragraphs, headings, lists, colored code, quotes, tables,
/// **bold**, *italic*, `code`, links and @mentions. With [maxLines] a compact preview without blocks (job card).
class RichBody extends StatefulWidget {
  const RichBody(
    this.text, {
    this.style,
    this.maxLines,
    this.openLink = _openExternal,
    this.extraAction,
    super.key,
  });

  final String text;
  final TextStyle? style;
  final int? maxLines;
  final LinkOpener openLink;

  /// Adds an entry to the menu of a text selection (long press on the text), e.g. "Save as knowledge".
  final ({String label, VoidCallback onPressed})? extraAction;

  @override
  State<RichBody> createState() => _RichBodyState();
}

class _RichBodyState extends State<RichBody> {
  final List<TapGestureRecognizer> _recognizers = [];

  @override
  void dispose() {
    _disposeRecognizers();
    super.dispose();
  }

  void _disposeRecognizers() {
    for (final recognizer in _recognizers) {
      recognizer.dispose();
    }
    _recognizers.clear();
  }

  InlineSpan _part(InlinePart part, OrcaColors colors) {
    switch (part.style) {
      case InlineStyle.plain:
        return TextSpan(text: part.text);
      case InlineStyle.strong:
        return TextSpan(
          text: part.text,
          style: const TextStyle(fontWeight: FontWeight.w700),
        );
      case InlineStyle.em:
        return TextSpan(
          text: part.text,
          style: const TextStyle(fontStyle: FontStyle.italic),
        );
      case InlineStyle.code:
        return TextSpan(
          text: part.text,
          style: TextStyle(
            fontFamily: 'monospace',
            fontSize: 13,
            backgroundColor: colors.muted,
          ),
        );
      case InlineStyle.mention:
        return TextSpan(
          text: part.text,
          style: TextStyle(
            color: colors.accentForeground,
            backgroundColor: colors.accent,
            fontWeight: FontWeight.w600,
          ),
        );
      case InlineStyle.job:
        final number = part.jobNumber ?? 0;
        final links = JobLinks.maybeOf(context);
        if (links == null || !links.has(number)) {
          return part.text.startsWith('@')
              ? _part(InlinePart(part.text, InlineStyle.mention), colors)
              : TextSpan(text: part.text);
        }
        final recognizer = TapGestureRecognizer()
          ..onTap = () => links.open(number);
        _recognizers.add(recognizer);
        return TextSpan(
          text: part.text,
          recognizer: recognizer,
          style: TextStyle(
            color: colors.primary,
            fontWeight: FontWeight.w600,
            decoration: TextDecoration.underline,
            decorationColor: colors.primary,
          ),
        );
      case InlineStyle.link:
        final uri = Uri.tryParse(part.href ?? '');
        final recognizer = TapGestureRecognizer();
        if (uri != null) {
          recognizer.onTap = () => widget.openLink(uri);
        }
        _recognizers.add(recognizer);
        return TextSpan(
          text: part.text,
          recognizer: recognizer,
          style: TextStyle(
            color: colors.primary,
            decoration: TextDecoration.underline,
            decorationColor: colors.primary,
          ),
        );
    }
  }

  List<InlineSpan> _line(InlineLine line, OrcaColors colors) => [
    for (final part in line) _part(part, colors),
  ];

  List<InlineSpan> _lines(List<InlineLine> lines, OrcaColors colors) => [
    for (var index = 0; index < lines.length; index++) ...[
      if (index > 0) const TextSpan(text: '\n'),
      ..._line(lines[index], colors),
    ],
  ];

  Color _tokenColor(CodeTokenKind kind, OrcaColors colors) => switch (kind) {
    CodeTokenKind.plain => colors.terminalForeground,
    CodeTokenKind.comment => colors.terminalMuted,
    CodeTokenKind.string || CodeTokenKind.added => const Color(0xFF86EFAC),
    CodeTokenKind.keyword => const Color(0xFFC4B5FD),
    CodeTokenKind.number => const Color(0xFFFCD34D),
    CodeTokenKind.removed => colors.terminalError,
    CodeTokenKind.meta => colors.terminalAccent,
  };

  Widget _block(RichBlock block, TextStyle base, OrcaColors colors) {
    switch (block) {
      case ParagraphBlock(:final lines):
        return Text.rich(
          TextSpan(style: base, children: _lines(lines, colors)),
        );
      case HeadingBlock(:final parts):
        return Text.rich(
          TextSpan(
            style: base.copyWith(fontWeight: FontWeight.w700, fontSize: 16),
            children: _line(parts, colors),
          ),
        );
      case ListBlock(:final ordered, :final start, :final items):
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (var index = 0; index < items.length; index++)
              Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: ordered ? 24 : 16,
                      child: Text(
                        ordered ? '${start + index}.' : '•',
                        style: base.copyWith(color: colors.mutedForeground),
                      ),
                    ),
                    Expanded(
                      child: Text.rich(
                        TextSpan(
                          style: base,
                          children: _line(items[index], colors),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
          ],
        );
      case CodeBlock(:final language, :final text):
        return Container(
          key: const Key('code-block'),
          width: double.infinity,
          decoration: BoxDecoration(
            color: colors.terminalBackground,
            border: Border.all(color: colors.border),
            borderRadius: BorderRadius.circular(8),
          ),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(10),
            child: Text.rich(
              TextSpan(
                style: TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 12.5,
                  height: 1.45,
                  color: colors.terminalForeground,
                ),
                children: [
                  for (final token in codeTokens(text, language))
                    TextSpan(
                      text: token.text,
                      style: TextStyle(color: _tokenColor(token.kind, colors)),
                    ),
                ],
              ),
            ),
          ),
        );
      case QuoteBlock(:final lines):
        return Container(
          padding: const EdgeInsets.only(left: 10),
          decoration: BoxDecoration(
            border: Border(left: BorderSide(color: colors.border, width: 3)),
          ),
          child: Text.rich(
            TextSpan(
              style: base.copyWith(color: colors.mutedForeground),
              children: _lines(lines, colors),
            ),
          ),
        );
      case TableBlock(:final header, :final rows):
        final columns = [
          header.length,
          for (final row in rows) row.length,
        ].fold<int>(0, (max, length) => length > max ? length : max);
        TableRow row(List<InlineLine> cells, {bool head = false}) => TableRow(
          decoration: head ? BoxDecoration(color: colors.muted) : null,
          children: [
            for (var index = 0; index < columns; index++)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                child: Text.rich(
                  TextSpan(
                    style: head
                        ? base.copyWith(fontWeight: FontWeight.w600)
                        : base,
                    children: index < cells.length
                        ? _line(cells[index], colors)
                        : const <InlineSpan>[],
                  ),
                ),
              ),
          ],
        );
        return SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Table(
            defaultColumnWidth: const IntrinsicColumnWidth(),
            border: TableBorder.all(
              color: colors.border,
              borderRadius: BorderRadius.circular(6),
            ),
            children: [
              row(header, head: true),
              for (final cells in rows) row(cells),
            ],
          ),
        );
      case RuleBlock():
        return Divider(color: colors.border, height: 16);
    }
  }

  /// Compact preview: all blocks as text, lines separated, without code boxes.
  List<InlineSpan> _compact(List<RichBlock> blocks, OrcaColors colors) {
    final spans = <InlineSpan>[];
    void separate() {
      if (spans.isNotEmpty) {
        spans.add(const TextSpan(text: '\n'));
      }
    }

    for (final block in blocks) {
      switch (block) {
        case ParagraphBlock(:final lines) || QuoteBlock(:final lines):
          separate();
          spans.addAll(_lines(lines, colors));
        case HeadingBlock(:final parts):
          separate();
          spans.add(
            TextSpan(
              style: const TextStyle(fontWeight: FontWeight.w700),
              children: _line(parts, colors),
            ),
          );
        case ListBlock(:final ordered, :final start, :final items):
          for (var index = 0; index < items.length; index++) {
            separate();
            spans
              ..add(TextSpan(text: ordered ? '${start + index}. ' : '• '))
              ..addAll(_line(items[index], colors));
          }
        case CodeBlock(:final text):
          separate();
          spans.add(
            TextSpan(
              text: text,
              style: TextStyle(
                fontFamily: 'monospace',
                fontSize: 12.5,
                backgroundColor: colors.muted,
              ),
            ),
          );
        case TableBlock(:final header):
          separate();
          for (var index = 0; index < header.length; index++) {
            if (index > 0) {
              spans.add(const TextSpan(text: ' · '));
            }
            spans.addAll(_line(header[index], colors));
          }
        case RuleBlock():
          break;
      }
    }
    return spans;
  }

  @override
  Widget build(BuildContext context) {
    _disposeRecognizers();
    final colors = OrcaColors.of(context);
    final base = widget.style ?? DefaultTextStyle.of(context).style;
    final blocks = richBlocks(widget.text);
    final maxLines = widget.maxLines;
    if (maxLines != null) {
      return Text.rich(
        TextSpan(style: base, children: _compact(blocks, colors)),
        maxLines: maxLines,
        overflow: TextOverflow.ellipsis,
      );
    }
    final extra = widget.extraAction;
    return SelectionArea(
      contextMenuBuilder: extra == null
          ? null
          : (context, state) => AdaptiveTextSelectionToolbar.buttonItems(
              anchors: state.contextMenuAnchors,
              buttonItems: [
                ...state.contextMenuButtonItems,
                ContextMenuButtonItem(
                  label: extra.label,
                  onPressed: () {
                    state.hideToolbar();
                    extra.onPressed();
                  },
                ),
              ],
            ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var index = 0; index < blocks.length; index++)
            Padding(
              padding: EdgeInsets.only(top: index == 0 ? 0 : 8),
              child: _block(blocks[index], base, colors),
            ),
        ],
      ),
    );
  }
}
