import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Loads a board image [width] pixels wide; `null` = the original.
typedef BoardImageLoader = Future<Uint8List> Function(
  String fileId,
  int? width,
);

/// Default color of strokes and text ("ink", `BOARD_INK`); drawn light in dark mode like in the web app.
const int boardInk = 0xFF1E1E1E;

/// Images narrower than this on screen show only a placeholder and load nothing.
const double minImagePixels = 12;

/// Widths of the previews the server scales to (`?w=`, like `PREVIEW_WIDTHS` in the web app); images drawn larger
/// on screen load the original, so zooming far in shows the full resolution.
const List<int> previewWidths = [256, 512, 1024, 1600];

/// Preview width for an image drawn [screenWidth] logical pixels wide; `null` = the original.
int? previewWidthFor(double screenWidth, double pixelRatio) {
  final needed = screenWidth * math.max(1, pixelRatio);
  for (final width in previewWidths) {
    if (width >= needed) {
      return width;
    }
  }
  return null;
}

Color boardInkColor(int color, {required bool dark}) =>
    dark && color == boardInk ? const Color(0xFFE6E6E6) : Color(color);

/// One element at its board position (the parent stack is in board coordinates).
class BoardElementView extends StatelessWidget {
  const BoardElementView({
    required this.element,
    required this.dark,
    required this.scale,
    required this.pixelRatio,
    required this.imageBytes,
    super.key,
  });

  final BoardElement element;
  final bool dark;

  /// Zoom of the view: images too small on screen are not loaded, larger ones load in a matching resolution.
  final double scale;
  final double pixelRatio;
  final BoardImageLoader imageBytes;

  @override
  Widget build(BuildContext context) {
    final data = element.data;
    switch (data) {
      case BoardStroke():
      case BoardShape():
        final box = data.bounds;
        return Positioned(
          left: box.left,
          top: box.top,
          width: box.width,
          height: box.height,
          child: CustomPaint(
            painter: BoardShapePainter(
              data: data,
              offset: box.topLeft,
              dark: dark,
            ),
          ),
        );
      case BoardText(
        :final x,
        :final y,
        :final width,
        :final text,
        :final fontSize,
        :final color,
      ):
        return Positioned(
          left: x,
          top: y,
          width: width,
          child: Text(
            text,
            style: TextStyle(
              fontSize: fontSize,
              color: boardInkColor(color, dark: dark),
              height: 1.25,
            ),
          ),
        );
      case BoardNote(:final rect, :final text, :final color):
        return Positioned(
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: Color(color),
              borderRadius: BorderRadius.circular(4),
              boxShadow: const [
                BoxShadow(
                  color: Color(0x22000000),
                  blurRadius: 6,
                  offset: Offset(0, 2),
                ),
              ],
            ),
            child: Text(
              text,
              overflow: TextOverflow.fade,
              style: const TextStyle(
                color: Color(0xFF1E1E1E),
                fontSize: 18,
                height: 1.3,
              ),
            ),
          ),
        );
      case BoardImage(:final rect, :final fileId):
        final screenWidth = rect.width * scale;
        return Positioned(
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          child: screenWidth < minImagePixels
              ? const ColoredBox(color: Color(0x14000000))
              : BoardImageView(
                  fileId: fileId,
                  width: previewWidthFor(screenWidth, pixelRatio),
                  imageBytes: imageBytes,
                ),
        );
      case BoardKnowledge(
        :final rect,
        :final entryKind,
        :final title,
        :final entryId,
      ):
        return Positioned(
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          child: BoardKnowledgeCard(
            key: ValueKey('board-knowledge-$entryId'),
            kind: entryKind,
            title: title,
            dark: dark,
          ),
        );
      case BoardComment():
        // Pins are drawn above the board in screen size (see BoardView).
        return const SizedBox.shrink();
    }
  }
}

/// Card of a knowledge entry on the board: a badge with the kind of the entry and its title.
class BoardKnowledgeCard extends StatelessWidget {
  const BoardKnowledgeCard({
    required this.kind,
    required this.title,
    required this.dark,
    super.key,
  });

  final KnowledgeKind kind;
  final String title;
  final bool dark;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final tone = colors.tone(Tone.info);
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
      decoration: BoxDecoration(
        color: dark ? const Color(0xFF22272E) : const Color(0xFFFFFFFF),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: colors.primary, width: 2),
        boxShadow: const [
          BoxShadow(
            color: Color(0x22000000),
            blurRadius: 6,
            offset: Offset(0, 2),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 1),
                decoration: BoxDecoration(
                  color: tone.background,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.lightbulb_outline,
                      size: 13,
                      color: tone.foreground,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      knowledgeKindLabel(l10n, kind),
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: tone.foreground,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Expanded(
            child: Text(
              title,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 15,
                height: 1.2,
                fontWeight: FontWeight.w600,
                color: dark ? const Color(0xFFE6E6E6) : const Color(0xFF1E1E1E),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// An image on the board in the resolution [width] (`null` = original). While a sharper version loads, the one
/// already shown stays, so zooming never flickers.
class BoardImageView extends StatefulWidget {
  const BoardImageView({
    required this.fileId,
    required this.width,
    required this.imageBytes,
    super.key,
  });

  final String fileId;
  final int? width;
  final BoardImageLoader imageBytes;

  @override
  State<BoardImageView> createState() => _BoardImageViewState();
}

class _BoardImageViewState extends State<BoardImageView> {
  Uint8List? _bytes;
  int? _shownWidth;
  bool _failed = false;
  int _request = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(BoardImageView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.fileId != widget.fileId) {
      _bytes = null;
      _load();
    } else if (oldWidget.width != widget.width) {
      _load();
    }
  }

  void _load() {
    final request = ++_request;
    final width = widget.width;
    unawaited(
      widget
          .imageBytes(widget.fileId, width)
          .then(
            (bytes) {
              if (mounted && request == _request) {
                setState(() {
                  _bytes = bytes;
                  _shownWidth = width;
                  _failed = false;
                });
              }
            },
            onError: (Object _) {
              if (mounted && request == _request && _bytes == null) {
                setState(() => _failed = true);
              }
            },
          ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final bytes = _bytes;
    if (bytes == null) {
      return ColoredBox(
        color: const Color(0x14000000),
        child: Center(
          child: Icon(
            _failed ? Icons.broken_image_outlined : Icons.image_outlined,
          ),
        ),
      );
    }
    return Image.memory(
      bytes,
      key: ValueKey('board-image-${widget.fileId}-${_shownWidth ?? 'full'}'),
      fit: BoxFit.fill,
      // Originals are decoded at most 4096 wide (the server never sends larger previews).
      cacheWidth: _shownWidth ?? 4096,
      gaplessPlayback: true,
      filterQuality: FilterQuality.medium,
      errorBuilder: (_, _, _) => const Icon(Icons.broken_image_outlined),
    );
  }
}

/// The pin of a comment (32 pixels on screen at every zoom).
class CommentPin extends StatelessWidget {
  const CommentPin({required this.comment, super.key});

  final BoardComment comment;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final background = comment.resolved
        ? colors.mutedForeground
        : colors.primary;
    return Container(
      width: 32,
      height: 32,
      decoration: BoxDecoration(
        color: background,
        borderRadius: const BorderRadius.only(
          topLeft: Radius.circular(16),
          topRight: Radius.circular(16),
          bottomRight: Radius.circular(16),
        ),
        boxShadow: const [BoxShadow(color: Color(0x33000000), blurRadius: 4)],
      ),
      child: Center(
        child: comment.replies.isEmpty
            ? Icon(Icons.chat_bubble, size: 16, color: colors.primaryForeground)
            : Text(
                '${comment.replies.length + 1}',
                style: TextStyle(
                  color: colors.primaryForeground,
                  fontWeight: FontWeight.w700,
                  fontSize: 13,
                ),
              ),
      ),
    );
  }
}

/// What the person did in the comment sheet.
sealed class CommentAction {
  const CommentAction();
}

final class CommentReply extends CommentAction {
  const CommentReply(this.text);
  final String text;
}

final class CommentResolve extends CommentAction {
  const CommentResolve(this.resolved);
  final bool resolved;
}

final class CommentDelete extends CommentAction {
  const CommentDelete();
}

/// A comment with its replies; with [editable] also reply, resolve and delete.
class CommentSheet extends StatefulWidget {
  const CommentSheet({
    required this.element,
    required this.comment,
    required this.editable,
    super.key,
  });

  final BoardElement element;
  final BoardComment comment;
  final bool editable;

  @override
  State<CommentSheet> createState() => _CommentSheetState();
}

class _CommentSheetState extends State<CommentSheet> {
  final TextEditingController _reply = TextEditingController();

  @override
  void dispose() {
    _reply.dispose();
    super.dispose();
  }

  void _sendReply() {
    final text = _reply.text.trim();
    if (text.isNotEmpty) {
      Navigator.of(context).pop(CommentReply(text));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final locale = Localizations.localeOf(context).toLanguageTag();
    final comment = widget.comment;
    Widget entry(String author, DateTime time, String text) => Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Avatar(name: author, size: 28),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '$author · ${dateLabel(time, locale)} ${timeLabel(time, locale)}',
                  style: TextStyle(color: colors.mutedForeground, fontSize: 12),
                ),
                const SizedBox(height: 2),
                SelectableText(text),
              ],
            ),
          ),
        ],
      ),
    );
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * 0.7,
          ),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
            children: [
              Row(
                children: [
                  Text(
                    l10n.boardComment,
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: 16,
                    ),
                  ),
                  const SizedBox(width: 8),
                  if (comment.resolved)
                    Pill(label: l10n.boardCommentResolved, tone: Tone.success),
                  const Spacer(),
                  if (widget.editable) ...[
                    TextButton(
                      key: const ValueKey('comment-resolve'),
                      onPressed: () =>
                          Navigator.of(context)
                              .pop(CommentResolve(!comment.resolved)),
                      child: Text(
                        comment.resolved
                            ? l10n.boardCommentReopen
                            : l10n.boardCommentResolve,
                      ),
                    ),
                    IconButton(
                      key: const ValueKey('comment-delete'),
                      tooltip: l10n.boardDeleteElement,
                      color: colors.destructive,
                      onPressed: () =>
                          Navigator.of(context).pop(const CommentDelete()),
                      icon: const Icon(Icons.delete_outline),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 12),
              entry(
                widget.element.createdBy.name,
                widget.element.updatedAt,
                comment.text,
              ),
              for (final reply in comment.replies)
                entry(reply.author.name, reply.createdAt, reply.text),
              if (widget.editable)
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        key: const ValueKey('comment-reply'),
                        controller: _reply,
                        minLines: 1,
                        maxLines: 4,
                        maxLength: 10000,
                        buildCounter: (
                          _, {
                          required currentLength,
                          required isFocused,
                          maxLength,
                        }) => null,
                        decoration: InputDecoration(
                          hintText: l10n.boardReplyHint,
                        ),
                        onSubmitted: (_) => _sendReply(),
                      ),
                    ),
                    IconButton(
                      key: const ValueKey('comment-send'),
                      tooltip: l10n.boardReply,
                      onPressed: _sendReply,
                      icon: const Icon(Icons.send),
                    ),
                  ],
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Draws strokes and shapes. [offset] is the board position of the paint area's top left corner.
class BoardShapePainter extends CustomPainter {
  BoardShapePainter({
    required this.data,
    required this.offset,
    required this.dark,
  });

  final BoardElementData data;
  final Offset offset;
  final bool dark;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.translate(-offset.dx, -offset.dy);
    paintBoardShape(canvas, data, dark: dark);
  }

  @override
  bool shouldRepaint(BoardShapePainter oldDelegate) =>
      oldDelegate.data != data ||
      oldDelegate.offset != offset ||
      oldDelegate.dark != dark;
}

/// Draws a stroke or shape in board coordinates onto [canvas].
void paintBoardShape(
  Canvas canvas,
  BoardElementData data, {
  required bool dark,
}) {
  switch (data) {
    case BoardStroke(
      :final origin,
      :final points,
      :final color,
      size: final width,
    ):
      final paint = Paint()
        ..color = boardInkColor(color, dark: dark)
        ..style = PaintingStyle.stroke
        ..strokeWidth = width
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round;
      if (points.length == 1) {
        canvas.drawCircle(
          origin + points.first,
          width / 2,
          paint..style = PaintingStyle.fill,
        );
        return;
      }
      // Smooth through the midpoints, like a simple version of perfect-freehand.
      final path = Path()
        ..moveTo(origin.dx + points.first.dx, origin.dy + points.first.dy);
      for (var i = 1; i < points.length - 1; i++) {
        final current = origin + points[i];
        final mid = origin + (points[i] + points[i + 1]) / 2;
        path.quadraticBezierTo(current.dx, current.dy, mid.dx, mid.dy);
      }
      final last = origin + points.last;
      path.lineTo(last.dx, last.dy);
      canvas.drawPath(path, paint);
    case BoardShape(
      :final shape,
      :final x,
      :final y,
      :final w,
      :final h,
      :final color,
      :final fill,
      size: final width,
    ):
      final stroke = Paint()
        ..color = boardInkColor(color, dark: dark)
        ..style = PaintingStyle.stroke
        ..strokeWidth = width
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round;
      final rect = Rect.fromPoints(Offset(x, y), Offset(x + w, y + h));
      switch (shape) {
        case BoardShapeKind.rect:
          if (fill != null) {
            canvas.drawRect(rect, Paint()..color = Color(fill));
          }
          canvas.drawRect(rect, stroke);
        case BoardShapeKind.ellipse:
          if (fill != null) {
            canvas.drawOval(rect, Paint()..color = Color(fill));
          }
          canvas.drawOval(rect, stroke);
        case BoardShapeKind.line:
          canvas.drawLine(Offset(x, y), Offset(x + w, y + h), stroke);
        case BoardShapeKind.arrow:
          final start = Offset(x, y);
          final end = Offset(x + w, y + h);
          canvas.drawLine(start, end, stroke);
          final angle = math.atan2(h, w);
          final head = math.max(12, width * 4).toDouble();
          for (final side in [-1, 1]) {
            final a = angle + math.pi + side * math.pi / 7;
            canvas.drawLine(
              end,
              end + Offset(math.cos(a), math.sin(a)) * head,
              stroke,
            );
          }
      }
    case BoardText() ||
        BoardNote() ||
        BoardImage() ||
        BoardKnowledge() ||
        BoardComment():
      break;
  }
}
