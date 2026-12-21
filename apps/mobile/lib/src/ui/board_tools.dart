import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Tools of the board's toolbar (like `BoardTool` in the web app; panning and zooming always work with two fingers).
enum BoardTool {
  select,
  pen,
  eraser,
  rect,
  ellipse,
  arrow,
  text,
  note,
  comment;

  /// Does the tool draw with a color and stroke width?
  bool get usesColor => switch (this) {
    pen || rect || ellipse || arrow || text => true,
    _ => false,
  };

  bool get isShape => switch (this) {
    rect || ellipse || arrow => true,
    _ => false,
  };

  bool get usesSize => switch (this) {
    pen || rect || ellipse || arrow => true,
    _ => false,
  };

  IconData get icon => switch (this) {
    select => Icons.pan_tool_alt_outlined,
    pen => Icons.draw_outlined,
    eraser => Icons.cleaning_services_outlined,
    rect => Icons.crop_square,
    ellipse => Icons.circle_outlined,
    arrow => Icons.arrow_outward,
    text => Icons.title,
    note => Icons.sticky_note_2_outlined,
    comment => Icons.add_comment_outlined,
  };

  String label(AppLocalizations l10n) => switch (this) {
    select => l10n.boardToolSelect,
    pen => l10n.boardToolPen,
    eraser => l10n.boardToolEraser,
    rect => l10n.boardToolRect,
    ellipse => l10n.boardToolEllipse,
    arrow => l10n.boardToolArrow,
    text => l10n.boardToolText,
    note => l10n.boardToolNote,
    comment => l10n.boardToolComment,
  };
}

/// Colors for strokes, shapes and text (`BOARD_PALETTE`).
const List<int> boardPalette = [
  0xFF1E1E1E,
  0xFFE03131,
  0xFFF08C00,
  0xFF2F9E44,
  0xFF1572A1,
  0xFF3FC1D6,
  0xFF9C36B5,
  0xFF868E96,
];

/// Background colors of notes (`BOARD_NOTE_COLORS`).
const List<int> boardNoteColors = [
  0xFFFFF3BF,
  0xFFFFD8A8,
  0xFFD3F9D8,
  0xFFD0EBFF,
  0xFFF3D9FA,
  0xFFFFE3E3,
];

/// Stroke widths in screen pixels; the stroke is stored in board units, so it looks the same at every zoom.
const List<double> boardStrokeSizes = [2, 4, 8];

/// The toolbar below the board: tools, image, undo and, for drawing tools, color and width.
class BoardToolbar extends StatelessWidget {
  const BoardToolbar({
    required this.tool,
    required this.shape,
    required this.color,
    required this.noteColor,
    required this.size,
    required this.canUndo,
    required this.uploading,
    required this.onTool,
    required this.onColor,
    required this.onNoteColor,
    required this.onSize,
    required this.onImage,
    required this.onUndo,
    super.key,
  });

  final BoardTool tool;

  /// The shape the shape button stands for (the last one chosen).
  final BoardTool shape;
  final int color;
  final int noteColor;
  final double size;
  final bool canUndo;
  final bool uploading;
  final ValueChanged<BoardTool> onTool;
  final ValueChanged<int> onColor;
  final ValueChanged<int> onNoteColor;
  final ValueChanged<double> onSize;
  final VoidCallback onImage;
  final VoidCallback onUndo;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final dark = Theme.of(context).brightness == Brightness.dark;
    Widget swatch(int value, bool selected, ValueChanged<int> onTap) {
      final shown = dark && value == boardPalette.first
          ? const Color(0xFFE6E6E6)
          : Color(value);
      return GestureDetector(
        key: ValueKey('board-color-${value.toRadixString(16)}'),
        onTap: () => onTap(value),
        child: Container(
          width: 28,
          height: 28,
          margin: const EdgeInsets.symmetric(horizontal: 3),
          decoration: BoxDecoration(
            color: shown,
            shape: BoxShape.circle,
            border: Border.all(
              color: selected ? colors.primary : colors.border,
              width: selected ? 3 : 1,
            ),
          ),
        ),
      );
    }

    Widget toolButton(BoardTool value, {bool active = false}) => IconButton(
      key: ValueKey('board-tool-${value.name}'),
      tooltip: value.label(l10n),
      isSelected: active,
      visualDensity: VisualDensity.compact,
      style: IconButton.styleFrom(
        backgroundColor: active ? colors.primary.withValues(alpha: 0.14) : null,
      ),
      color: active ? colors.primary : null,
      onPressed: () => onTool(value),
      icon: Icon(value.icon),
    );

    final options = <Widget>[
      if (tool.isShape) ...[
        for (final value in [
          BoardTool.rect,
          BoardTool.ellipse,
          BoardTool.arrow,
        ])
          toolButton(value, active: value == tool),
        const SizedBox(width: 8),
      ],
      if (tool.usesColor)
        for (final value in boardPalette)
          swatch(value, value == color, onColor),
      if (tool == BoardTool.note)
        for (final value in boardNoteColors)
          swatch(value, value == noteColor, onNoteColor),
      if (tool.usesSize) ...[
        const SizedBox(width: 8),
        for (final (index, value) in boardStrokeSizes.indexed)
          IconButton(
            key: ValueKey('board-size-$index'),
            tooltip: [
              l10n.boardSizeThin,
              l10n.boardSizeMedium,
              l10n.boardSizeThick,
            ][index],
            isSelected: value == size,
            onPressed: () => onSize(value),
            icon: Container(
              width: 22,
              height: value + 1,
              decoration: BoxDecoration(
                color: colors.foreground,
                borderRadius: BorderRadius.circular(value),
              ),
            ),
          ),
      ],
    ];
    return Material(
      color: colors.card,
      child: SafeArea(
        top: false,
        child: DecoratedBox(
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: colors.border)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (options.isNotEmpty)
                SizedBox(
                  height: 44,
                  child: ListView(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    children: [
                      for (final option in options) Center(child: option),
                    ],
                  ),
                ),
              SizedBox(
                height: 52,
                child: Row(
                  children: [
                    Expanded(
                      child: ListView(
                        scrollDirection: Axis.horizontal,
                        padding: const EdgeInsets.symmetric(horizontal: 4),
                        children: [
                          for (final value in [
                            BoardTool.select,
                            BoardTool.pen,
                            BoardTool.eraser,
                            shape,
                            BoardTool.text,
                            BoardTool.note,
                            BoardTool.comment,
                          ])
                            toolButton(
                              value,
                              active:
                                  value == tool ||
                                  (value == shape && tool.isShape),
                            ),
                          IconButton(
                            key: const ValueKey('board-add-image'),
                            tooltip: l10n.boardAddImage,
                            visualDensity: VisualDensity.compact,
                            onPressed: uploading ? null : onImage,
                            icon: uploading
                                ? const SizedBox(
                                    width: 20,
                                    height: 20,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  )
                                : const Icon(
                                    Icons.add_photo_alternate_outlined,
                                  ),
                          ),
                        ],
                      ),
                    ),
                    Container(width: 1, height: 28, color: colors.border),
                    IconButton(
                      key: const ValueKey('board-undo'),
                      tooltip: l10n.boardUndo,
                      onPressed: canUndo ? onUndo : null,
                      icon: const Icon(Icons.undo),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
