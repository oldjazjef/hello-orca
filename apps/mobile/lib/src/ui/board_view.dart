import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Loads the whole board.
typedef BoardLoader = Future<BoardSnapshot> Function();

/// Loads the changes since a version.
typedef BoardChangesLoader = Future<BoardChanges> Function(int since);

/// Default color of strokes and text ("ink", `BOARD_INK`); drawn light in dark mode like in the web app.
const int boardInk = 0xFF1E1E1E;

/// Space around the elements.
const double _margin = 80;

/// Images narrower than this on screen show only a placeholder and load nothing.
const double _minImagePixels = 12;

/// The project's board as a zoomable view (read only). [liveVersion] is the newest version reported live; when it is
/// newer than the shown board, the view fetches the changes.
class BoardView extends StatefulWidget {
  const BoardView({
    required this.load,
    required this.changes,
    required this.imageBytes,
    required this.liveVersion,
    super.key,
  });

  final BoardLoader load;
  final BoardChangesLoader changes;
  final Future<Uint8List> Function(String fileId) imageBytes;
  final int liveVersion;

  @override
  State<BoardView> createState() => _BoardViewState();
}

class _BoardViewState extends State<BoardView> {
  final TransformationController _transform = TransformationController();
  BoardSnapshot? _board;
  OrcaException? _error;
  bool _syncing = false;
  bool _fitted = false;
  Size _viewport = Size.zero;

  /// Part of the board (content coordinates) whose elements are built: the view plus half a view around it. Large
  /// boards then build and load only what can be seen.
  Rect? _built;
  double _builtScale = 1;

  /// The first fit happens while building; the build then updates the built area itself.
  bool _inBuild = false;

  @override
  void initState() {
    super.initState();
    _transform.addListener(_onTransform);
    unawaited(_loadAll());
  }

  /// The visible part of the board in content coordinates.
  Rect _visible() => MatrixUtils.transformRect(
    Matrix4.inverted(_transform.value),
    Offset.zero & _viewport,
  );

  /// Rebuilds once the view leaves the built area or the zoom changed a lot (small images start or stop loading).
  void _onTransform() {
    if (_viewport.isEmpty || !mounted || _inBuild) {
      return;
    }
    final built = _built;
    final visible = _visible();
    final ratio = _viewport.width / visible.width / _builtScale;
    if (built == null ||
        !_contains(built, visible) ||
        ratio > 1.5 ||
        ratio < 1 / 1.5) {
      setState(_updateBuilt);
    }
  }

  void _updateBuilt() {
    final visible = _visible();
    _built = visible.inflate(math.max(visible.width, visible.height) / 2);
    // Zoom of the view (getMaxScaleOnAxis would also count the unscaled z axis).
    _builtScale = _viewport.width / visible.width;
  }

  static bool _contains(Rect outer, Rect inner) =>
      inner.left >= outer.left &&
      inner.top >= outer.top &&
      inner.right <= outer.right &&
      inner.bottom <= outer.bottom;

  @override
  void didUpdateWidget(BoardView oldWidget) {
    super.didUpdateWidget(oldWidget);
    final board = _board;
    if (board != null && widget.liveVersion > board.version) {
      unawaited(_sync());
    }
  }

  @override
  void dispose() {
    _transform.removeListener(_onTransform);
    _transform.dispose();
    super.dispose();
  }

  Future<void> _loadAll() async {
    try {
      final board = await widget.load();
      if (mounted) {
        setState(() {
          _board = board;
          _error = null;
        });
      }
    } on OrcaException catch (error) {
      if (mounted) {
        setState(() => _error = error);
      }
    }
  }

  /// Fetches the changes since the shown version; a reset reloads the whole board.
  Future<void> _sync() async {
    final board = _board;
    if (board == null || _syncing) {
      return;
    }
    _syncing = true;
    try {
      final changes = await widget.changes(board.version);
      if (!mounted) {
        return;
      }
      if (changes.reset) {
        await _loadAll();
      } else {
        setState(() => _board = board.apply(changes));
      }
    } on OrcaException {
      // The next live event or a reload tries again.
    } finally {
      _syncing = false;
    }
    if (mounted && widget.liveVersion > (_board?.version ?? 0)) {
      unawaited(_sync());
    }
  }

  /// Scales and moves the view so that the whole board fits.
  void _fit(Rect content) {
    if (_viewport.isEmpty) {
      return;
    }
    final scale = math.min(
      1.5,
      math.min(
        _viewport.width / content.width,
        _viewport.height / content.height,
      ),
    );
    final dx = (_viewport.width - content.width * scale) / 2;
    final dy = (_viewport.height - content.height * scale) / 2;
    _transform.value = Matrix4.identity()
      ..translateByDouble(dx, dy, 0, 1)
      ..scaleByDouble(scale, scale, 1, 1);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final error = _error;
    final board = _board;
    if (error != null && board == null) {
      return ErrorRetry(
        message: localizedErrorText(l10n, error),
        onRetry: () => unawaited(_loadAll()),
      );
    }
    if (board == null) {
      return const Center(child: CircularProgressIndicator());
    }
    final bounds = board.bounds;
    if (bounds == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Text(
            l10n.boardEmpty,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.mutedForeground),
          ),
        ),
      );
    }
    final content = bounds.inflate(_margin);
    final dark = Theme.of(context).brightness == Brightness.dark;
    return LayoutBuilder(
      builder: (context, constraints) {
        final resized = _viewport != constraints.biggest;
        _viewport = constraints.biggest;
        if (!_fitted) {
          _fitted = true;
          _inBuild = true;
          _fit(Rect.fromLTWH(0, 0, content.width, content.height));
          _inBuild = false;
          _built = null;
        }
        if (_built == null || resized) {
          _updateBuilt();
        }
        final built = _built!.shift(content.topLeft);
        return Stack(
          children: [
            Positioned.fill(
              child: ColoredBox(
                color: dark ? const Color(0xFF16191D) : const Color(0xFFFBFBFA),
                child: InteractiveViewer(
                  transformationController: _transform,
                  constrained: false,
                  minScale: 0.05,
                  maxScale: 8,
                  boundaryMargin: const EdgeInsets.all(double.infinity),
                  child: SizedBox(
                    width: content.width,
                    height: content.height,
                    child: Stack(
                      clipBehavior: Clip.none,
                      children: [
                        for (final element in board.ordered)
                          if (element.data.bounds.overlaps(built))
                            _ElementView(
                              key: ValueKey(element.id),
                              element: element,
                              origin: content.topLeft,
                              dark: dark,
                              scale: _builtScale,
                              imageBytes: widget.imageBytes,
                            ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            Positioned(
              left: 12,
              right: 64,
              bottom: 12,
              child: Text(
                l10n.boardReadOnlyHint,
                style: TextStyle(color: colors.mutedForeground, fontSize: 12),
              ),
            ),
            Positioned(
              right: 12,
              bottom: 12,
              child: FloatingActionButton.small(
                heroTag: null,
                tooltip: l10n.boardFit,
                onPressed: () =>
                    _fit(Rect.fromLTWH(0, 0, content.width, content.height)),
                child: const Icon(Icons.fit_screen),
              ),
            ),
          ],
        );
      },
    );
  }
}

Color _ink(int color, {required bool dark}) =>
    dark && color == boardInk ? const Color(0xFFE6E6E6) : Color(color);

/// One element, positioned in board coordinates relative to [origin].
class _ElementView extends StatelessWidget {
  const _ElementView({
    required this.element,
    required this.origin,
    required this.dark,
    required this.scale,
    required this.imageBytes,
    super.key,
  });

  final BoardElement element;
  final Offset origin;
  final bool dark;

  /// Zoom of the view; images too small on screen are not loaded.
  final double scale;
  final Future<Uint8List> Function(String fileId) imageBytes;

  @override
  Widget build(BuildContext context) {
    final data = element.data;
    switch (data) {
      case BoardStroke():
      case BoardShape():
        final box = data.bounds;
        return Positioned(
          left: box.left - origin.dx,
          top: box.top - origin.dy,
          width: box.width,
          height: box.height,
          child: IgnorePointer(
            child: CustomPaint(
              painter: _ShapePainter(
                data: data,
                offset: box.topLeft,
                dark: dark,
              ),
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
          left: x - origin.dx,
          top: y - origin.dy,
          width: width,
          child: Text(
            text,
            style: TextStyle(
              fontSize: fontSize,
              color: _ink(color, dark: dark),
              height: 1.25,
            ),
          ),
        );
      case BoardNote(:final rect, :final text, :final color):
        return Positioned(
          left: rect.left - origin.dx,
          top: rect.top - origin.dy,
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
                fontSize: 16,
                height: 1.3,
              ),
            ),
          ),
        );
      case BoardImage(:final rect, :final fileId):
        return Positioned(
          left: rect.left - origin.dx,
          top: rect.top - origin.dy,
          width: rect.width,
          height: rect.height,
          child: rect.width * scale < _minImagePixels
              ? const ColoredBox(color: Color(0x14000000))
              : FutureBuilder<Uint8List>(
                  future: imageBytes(fileId),
                  builder: (context, snapshot) {
                    final bytes = snapshot.data;
                    return bytes == null
                        ? ColoredBox(
                            color: const Color(0x14000000),
                            child: Center(
                              child: snapshot.hasError
                                  ? const Icon(Icons.broken_image_outlined)
                                  : const Icon(Icons.image_outlined),
                            ),
                          )
                        : Image.memory(
                            bytes,
                            fit: BoxFit.fill,
                            cacheWidth: 480,
                            gaplessPlayback: true,
                            errorBuilder: (_, _, _) =>
                                const Icon(Icons.broken_image_outlined),
                          );
                  },
                ),
        );
      case BoardComment(:final position):
        return Positioned(
          left: position.dx - origin.dx,
          top: position.dy - origin.dy - 32,
          child: _CommentPin(element: element, comment: data),
        );
    }
  }
}

class _CommentPin extends StatelessWidget {
  const _CommentPin({required this.element, required this.comment});

  final BoardElement element;
  final BoardComment comment;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final background = comment.resolved
        ? colors.mutedForeground
        : colors.primary;
    return GestureDetector(
      onTap: () => unawaited(
        showModalBottomSheet<void>(
          context: context,
          isScrollControlled: true,
          builder: (_) => _CommentSheet(element: element, comment: comment),
        ),
      ),
      child: Container(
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
              ? Icon(
                  Icons.chat_bubble,
                  size: 16,
                  color: colors.primaryForeground,
                )
              : Text(
                  '${comment.replies.length + 1}',
                  style: TextStyle(
                    color: colors.primaryForeground,
                    fontWeight: FontWeight.w700,
                    fontSize: 13,
                  ),
                ),
        ),
      ),
    );
  }
}

class _CommentSheet extends StatelessWidget {
  const _CommentSheet({required this.element, required this.comment});

  final BoardElement element;
  final BoardComment comment;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final locale = Localizations.localeOf(context).toLanguageTag();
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
    return SafeArea(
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
              ],
            ),
            const SizedBox(height: 12),
            entry(element.createdBy.name, element.updatedAt, comment.text),
            for (final reply in comment.replies)
              entry(reply.author.name, reply.createdAt, reply.text),
          ],
        ),
      ),
    );
  }
}

/// Draws strokes and shapes. [offset] is the board position of the paint area's top left corner.
class _ShapePainter extends CustomPainter {
  _ShapePainter({required this.data, required this.offset, required this.dark});

  final BoardElementData data;
  final Offset offset;
  final bool dark;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.translate(-offset.dx, -offset.dy);
    switch (data) {
      case BoardStroke(
        :final origin,
        :final points,
        :final color,
        size: final width,
      ):
        final paint = Paint()
          ..color = _ink(color, dark: dark)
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
          ..color = _ink(color, dark: dark)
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
      case BoardText() || BoardNote() || BoardImage() || BoardComment():
        break;
    }
  }

  @override
  bool shouldRepaint(_ShapePainter oldDelegate) =>
      oldDelegate.data != data ||
      oldDelegate.offset != offset ||
      oldDelegate.dark != dark;
}
