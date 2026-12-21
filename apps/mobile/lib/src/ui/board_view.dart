import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart'
    show PointerScrollEvent, PointerSignalEvent;
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/board_elements.dart';
import 'package:orca_mobile/src/ui/board_tools.dart';
import 'package:orca_mobile/src/ui/save_as_knowledge_sheet.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

export 'package:orca_mobile/src/ui/board_elements.dart'
    show BoardImageLoader, boardInk, previewWidthFor;

/// Loads the whole board.
typedef BoardLoader = Future<BoardSnapshot> Function();

/// Loads the changes since a version.
typedef BoardChangesLoader = Future<BoardChanges> Function(int since);

/// Space around the elements when fitting the view.
const double _margin = 80;

/// Zoom limits (1 = 100 %). Far in, images load in full resolution.
const double boardMinScale = 0.05;
const double boardMaxScale = 40;

/// Distance in screen pixels within which a tap hits an element.
const double _hitPixels = 10;

/// Size of a new note in board units (like the web app).
const double _noteSize = 200;

/// Font size of new text in screen pixels; stored in board units, so it reads the same at every zoom.
const double _textPixels = 24;

/// Writing to the board. Without it (read-only project) the board can only be looked at.
class BoardEditor {
  const BoardEditor({
    required this.send,
    required this.pickPhotos,
    required this.upload,
    this.saveAsKnowledge,
  });

  /// Applies operations on the server (all or none).
  final Future<BoardChanges> Function(List<BoardOp> ops) send;

  /// Lets the person take or choose photos (empty if cancelled).
  final Future<List<PendingFile>> Function(BuildContext context) pickPhotos;

  /// Stores an image in Files at the path.
  final Future<UploadedFile> Function(String path, Uint8List bytes) upload;

  /// Saves a note as a knowledge entry (`from-board-element`); `null` where the server has no knowledge base.
  final Future<KnowledgeEntry> Function(
    String elementId,
    KnowledgeKind kind,
    String? title,
  )?
  saveAsKnowledge;
}

/// The project's board as a zoomable view: pinch with two fingers to zoom and move, draw and place things with one
/// finger. [liveVersion] is the newest version reported live; when it is newer than the shown board, the view fetches
/// the changes. Without [editor] the board is read only.
class BoardView extends StatefulWidget {
  const BoardView({
    required this.load,
    required this.changes,
    required this.imageBytes,
    required this.liveVersion,
    this.editor,
    this.controller,
    this.onOpenKnowledge,
    super.key,
  });

  final BoardLoader load;
  final BoardChangesLoader changes;
  final BoardImageLoader imageBytes;
  final int liveVersion;
  final BoardEditor? editor;

  /// Opens the entry of a knowledge card (tap on the card, or on "Open entry" while it is selected).
  final ValueChanged<BoardKnowledge>? onOpenKnowledge;

  /// Maps board coordinates to the screen; given by tests, otherwise the view makes its own.
  final TransformationController? controller;

  @override
  State<BoardView> createState() => _BoardViewState();
}

/// A change to send: the operations and how the board looks with them (`null` = element deleted).
class _Change {
  const _Change(this.ops, this.local);

  final List<BoardOp> ops;
  final Map<String, BoardElementData?> local;
}

/// What a one- or two-finger gesture is doing.
sealed class _Gesture {
  const _Gesture();
}

/// Moving and zooming the view (two fingers, or one finger on empty space).
final class _ViewGesture extends _Gesture {
  _ViewGesture(this.start, this.focal);
  final Matrix4 start;
  final Offset focal;
}

final class _DrawGesture extends _Gesture {
  _DrawGesture(this.points);
  final List<Offset> points;
}

final class _ShapeGesture extends _Gesture {
  _ShapeGesture(this.start);
  final Offset start;
}

final class _MoveGesture extends _Gesture {
  _MoveGesture(this.id, this.start, this.original);
  final String id;
  final Offset start;
  final BoardElementData original;
}

final class _EraseGesture extends _Gesture {
  _EraseGesture();
  final Set<String> ids = <String>{};
}

class _BoardViewState extends State<BoardView> {
  late final TransformationController _transform =
      widget.controller ?? TransformationController();
  BoardSnapshot? _board;
  OrcaException? _error;
  bool _syncing = false;
  bool _fitted = false;
  Size _viewport = Size.zero;

  /// Part of the board whose elements are built: the view plus half a view around it. Large boards then build and
  /// load only what can be seen.
  Rect? _built;
  double _builtScale = 1;

  /// The first fit happens while building; the build then updates the built area itself.
  bool _inBuild = false;

  BoardTool _tool = BoardTool.select;
  BoardTool _shape = BoardTool.rect;
  int _color = boardPalette.first;
  int _noteColor = boardNoteColors.first;
  double _size = boardStrokeSizes[1];
  String? _selected;
  final List<_Change> _undo = <_Change>[];
  Future<void> _queue = Future<void>.value();
  int _uploading = 0;

  _Gesture? _gesture;
  Offset? _down;

  /// A second finger touched during this gesture: no drawing until all fingers are lifted.
  bool _multiTouch = false;
  int _pointers = 0;

  /// The stroke or shape being drawn (board coordinates).
  final ValueNotifier<BoardElementData?> _draft =
      ValueNotifier<BoardElementData?>(null);

  /// Elements shown elsewhere while dragging, and elements hidden while erasing.
  final Map<String, BoardElementData> _preview = <String, BoardElementData>{};
  final Set<String> _hidden = <String>{};

  bool get _editable => widget.editor != null;

  @override
  void initState() {
    super.initState();
    _transform.addListener(_onTransform);
    unawaited(_loadAll());
  }

  double get _scale => _transform.value.storage[0];

  Offset _toWorld(Offset local) {
    final storage = _transform.value.storage;
    return Offset(
      (local.dx - storage[12]) / storage[0],
      (local.dy - storage[13]) / storage[5],
    );
  }

  Offset _toScreen(Offset world) =>
      MatrixUtils.transformPoint(_transform.value, world);

  /// The visible part of the board in board coordinates.
  Rect _visible() => MatrixUtils.transformRect(
    Matrix4.inverted(_transform.value),
    Offset.zero & _viewport,
  );

  /// Rebuilds once the view leaves the built area or the zoom changed a lot (images change resolution).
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
    if (!_editable && _tool != BoardTool.select) {
      _tool = BoardTool.select;
      _selected = null;
    }
  }

  @override
  void dispose() {
    _transform.removeListener(_onTransform);
    if (widget.controller == null) {
      _transform.dispose();
    }
    _draft.dispose();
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
        setState(() => _board = _board!.apply(changes));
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

  // ------------------------------------------------------------------ Changes

  /// Shows the change at once and sends it; [undo] goes on the undo stack.
  void _commit(_Change change, {_Change? undo}) {
    final board = _board;
    final editor = widget.editor;
    if (board == null || editor == null || change.ops.isEmpty) {
      return;
    }
    setState(() {
      _board = _applyLocal(board, change.local);
      if (undo != null) {
        _undo.add(undo);
      }
    });
    _queue = _queue.then((_) => _send(editor, change));
  }

  Future<void> _send(BoardEditor editor, _Change change) async {
    try {
      final result = await editor.send(change.ops);
      final current = _board;
      if (!mounted || current == null) {
        return;
      }
      if (result.version == current.version + change.ops.length) {
        setState(() => _board = current.apply(result));
      } else if (result.version > current.version) {
        // Someone else changed the board in between: show ours now, fetch theirs.
        setState(
          () => _board = current.apply(
            BoardChanges(
              version: current.version,
              elements: result.elements,
              deleted: result.deleted,
              reset: false,
            ),
          ),
        );
        unawaited(_sync());
      }
    } on OrcaException catch (error) {
      if (!mounted) {
        return;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            localizedErrorText(AppLocalizations.of(context), error),
          ),
        ),
      );
      _undo.clear();
      await _loadAll();
    }
  }

  BoardSnapshot _applyLocal(
    BoardSnapshot board,
    Map<String, BoardElementData?> local,
  ) {
    final byId = <String, BoardElement>{
      for (final element in board.elements) element.id: element,
    };
    var top = board.elements.fold<int>(
      0,
      (max, element) => math.max(max, element.z),
    );
    final now = DateTime.now().toUtc();
    for (final MapEntry(key: id, value: data) in local.entries) {
      final existing = byId[id];
      if (data == null) {
        byId.remove(id);
      } else if (existing != null) {
        byId[id] = BoardElement(
          id: id,
          z: existing.z,
          data: data,
          createdBy: existing.createdBy,
          updatedAt: now,
        );
      } else {
        byId[id] = BoardElement(
          id: id,
          z: ++top,
          data: data,
          createdBy: FileAuthor(
            name: AppLocalizations.of(context).boardYou,
            agent: false,
          ),
          updatedAt: now,
        );
      }
    }
    return BoardSnapshot(
      version: board.version,
      elements: byId.values.toList(),
    );
  }

  void _create(BoardElementData data) {
    final id = newBoardId();
    _commit(
      _Change([BoardCreateOp(id, data)], {id: data}),
      undo: _Change([BoardDeleteOp(id)], {id: null}),
    );
  }

  void _delete(Iterable<BoardElement> elements) {
    final list = elements.take(boardOpsMax).toList();
    if (list.isEmpty) {
      return;
    }
    final restored = {for (final element in list) newBoardId(): element.data};
    _commit(
      _Change(
        [for (final element in list) BoardDeleteOp(element.id)],
        {for (final element in list) element.id: null},
      ),
      undo: _Change([
        for (final MapEntry(key: id, value: data) in restored.entries)
          BoardCreateOp(id, data),
      ], restored),
    );
    if (list.any((element) => element.id == _selected)) {
      _selected = null;
    }
  }

  void _move(String id, BoardElementData from, BoardElementData to) {
    _commit(
      _Change([BoardUpdateOp(id, movePatch(to.anchor))], {id: to}),
      undo: _Change([BoardUpdateOp(id, movePatch(from.anchor))], {id: from}),
    );
  }

  void _undoLast() {
    if (_undo.isEmpty) {
      return;
    }
    final change = _undo.removeLast();
    _selected = null;
    _commit(change);
  }

  BoardElement? _element(String? id) =>
      _board?.elements.where((element) => element.id == id).firstOrNull;

  // ------------------------------------------------------------------ Hits

  /// The topmost element (without comments) under the screen point.
  BoardElement? _hitAt(Offset local) {
    final board = _board;
    if (board == null) {
      return null;
    }
    final world = _toWorld(local);
    final tolerance = _hitPixels / _scale;
    final ordered = board.ordered;
    for (final element in ordered.reversed) {
      if (element.data is! BoardComment &&
          !_hidden.contains(element.id) &&
          (_preview[element.id] ?? element.data).hits(world, tolerance)) {
        return element;
      }
    }
    return null;
  }

  /// The comment whose pin (32 screen pixels, above its point) is under the screen point.
  BoardElement? _commentAt(Offset local) {
    final board = _board;
    if (board == null) {
      return null;
    }
    for (final element in board.ordered.reversed) {
      if (element.data case BoardComment(:final position)) {
        final pin = _toScreen(position);
        if (Rect.fromLTWH(
          pin.dx,
          pin.dy - 32,
          32,
          32,
        ).inflate(6).contains(local)) {
          return element;
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ Gestures

  void _onTapUp(TapUpDetails details) {
    final local = details.localPosition;
    if (_tool == BoardTool.select || _tool == BoardTool.comment) {
      final comment = _commentAt(local);
      if (comment != null) {
        unawaited(_openComment(comment));
        return;
      }
    }
    if (!_editable) {
      // Reading only: a tap on a knowledge card opens its entry.
      if (_tool == BoardTool.select) {
        if (_hitAt(local)?.data case final BoardKnowledge card) {
          widget.onOpenKnowledge?.call(card);
        }
      }
      return;
    }
    final world = _toWorld(local);
    switch (_tool) {
      case BoardTool.select:
        final hit = _hitAt(local);
        if (hit != null && hit.id == _selected && hit.data is BoardKnowledge) {
          // A second tap on a selected knowledge card opens the entry.
          widget.onOpenKnowledge?.call(hit.data as BoardKnowledge);
        } else {
          setState(() => _selected = hit?.id);
        }
      case BoardTool.pen:
        _create(
          BoardStroke(
            origin: world,
            points: const [Offset.zero],
            color: _color,
            size: _strokeSize,
          ),
        );
      case BoardTool.eraser:
        final hit = _hitAt(local);
        if (hit != null) {
          _delete([hit]);
        }
      case BoardTool.text:
        unawaited(_addText(world));
      case BoardTool.note:
        unawaited(_addNote(world));
      case BoardTool.comment:
        unawaited(_addComment(world));
      case BoardTool.rect || BoardTool.ellipse || BoardTool.arrow:
        break;
    }
  }

  double get _strokeSize => (_size / _scale).clamp(1, 64).toDouble();

  void _onScaleStart(ScaleStartDetails details) {
    final local = details.localFocalPoint;
    if (details.pointerCount >= 2) {
      _multiTouch = true;
    }
    final down = _down ?? local;
    if (_multiTouch || !_editable) {
      _gesture = _ViewGesture(_transform.value.clone(), local);
      return;
    }
    final world = _toWorld(down);
    switch (_tool) {
      case BoardTool.select:
        final selected = _element(_selected);
        final hit = _hitAt(down);
        if (selected != null && hit?.id == selected.id) {
          _gesture = _MoveGesture(selected.id, world, selected.data);
        } else {
          _gesture = _ViewGesture(_transform.value.clone(), local);
        }
      case BoardTool.pen:
        _gesture = _DrawGesture([world, _toWorld(local)]);
        _updateDraft();
      case BoardTool.eraser:
        final erase = _EraseGesture();
        _gesture = erase;
        _eraseAt(down);
        _eraseAt(local);
      case BoardTool.rect || BoardTool.ellipse || BoardTool.arrow:
        _gesture = _ShapeGesture(world);
        _draft.value = _shapeTo(world, _toWorld(local));
      case BoardTool.text || BoardTool.note || BoardTool.comment:
        _gesture = _ViewGesture(_transform.value.clone(), local);
    }
  }

  void _onScaleUpdate(ScaleUpdateDetails details) {
    final local = details.localFocalPoint;
    switch (_gesture) {
      case _ViewGesture(:final start, :final focal):
        final startScale = start.storage[0];
        final scale = (startScale * details.scale).clamp(
          boardMinScale,
          boardMaxScale,
        );
        final factor = scale / startScale;
        _transform.value = Matrix4.identity()
          ..translateByDouble(local.dx, local.dy, 0, 1)
          ..scaleByDouble(factor, factor, 1, 1)
          ..translateByDouble(-focal.dx, -focal.dy, 0, 1)
          ..multiply(start);
      case _DrawGesture(:final points):
        final world = _toWorld(local);
        if (points.length < boardStrokePointsMax &&
            (world - points.last).distance * _scale >= 1.5) {
          points.add(world);
          _updateDraft();
        }
      case _ShapeGesture(:final start):
        _draft.value = _shapeTo(start, _toWorld(local));
      case _MoveGesture(:final id, :final start, :final original):
        setState(() => _preview[id] = original.moved(_toWorld(local) - start));
      case _EraseGesture():
        _eraseAt(local);
      case null:
        break;
    }
  }

  void _onScaleEnd(ScaleEndDetails details) {
    final gesture = _gesture;
    _gesture = null;
    // Another finger is still down (it joined or stayed): this was the start of a pinch, not a drawing.
    final interrupted = details.pointerCount > 0;
    if (interrupted) {
      _multiTouch = true;
    }
    switch (gesture) {
      case _DrawGesture(:final points) when !interrupted:
        _create(
          BoardStroke(
            origin: points.first,
            points: [for (final point in points) point - points.first],
            color: _color,
            size: _strokeSize,
          ),
        );
      case _ShapeGesture():
        final draft = _draft.value;
        if (!interrupted &&
            draft is BoardShape &&
            Offset(draft.w, draft.h).distance * _scale >= 4) {
          _create(draft);
        }
      case _MoveGesture(:final id, :final original):
        final moved = _preview.remove(id);
        setState(() {});
        if (moved != null && moved.anchor != original.anchor) {
          _move(id, original, moved);
        }
      case _EraseGesture(:final ids):
        final board = _board;
        setState(_hidden.clear);
        if (board != null && !interrupted) {
          _delete(board.elements.where((element) => ids.contains(element.id)));
        }
      case _ViewGesture() || _DrawGesture() || null:
        break;
    }
    _draft.value = null;
    if (details.pointerCount == 0) {
      _down = null;
    }
  }

  void _updateDraft() {
    if (_gesture case _DrawGesture(:final points)) {
      _draft.value = BoardStroke(
        origin: points.first,
        points: [for (final point in points) point - points.first],
        color: _color,
        size: _strokeSize,
      );
    }
  }

  BoardShape _shapeTo(Offset start, Offset end) {
    final kind = switch (_tool) {
      BoardTool.ellipse => BoardShapeKind.ellipse,
      BoardTool.arrow => BoardShapeKind.arrow,
      _ => BoardShapeKind.rect,
    };
    final box = Rect.fromPoints(start, end);
    return kind == BoardShapeKind.arrow
        ? BoardShape(
            shape: kind,
            x: start.dx,
            y: start.dy,
            w: end.dx - start.dx,
            h: end.dy - start.dy,
            color: _color,
            fill: null,
            size: _strokeSize,
          )
        : BoardShape(
            shape: kind,
            x: box.left,
            y: box.top,
            w: box.width,
            h: box.height,
            color: _color,
            fill: null,
            size: _strokeSize,
          );
  }

  void _eraseAt(Offset local) {
    final gesture = _gesture;
    if (gesture is! _EraseGesture) {
      return;
    }
    final hit = _hitAt(local);
    if (hit != null && gesture.ids.add(hit.id)) {
      setState(() => _hidden.add(hit.id));
    }
  }

  // ------------------------------------------------------------------ Dialogs and actions

  Future<String?> _askText(
    String title, {
    String initial = '',
    bool allowEmpty = false,
  }) async {
    final text = await showDialog<String>(
      context: context,
      builder: (_) => _TextDialog(title: title, initial: initial),
    );
    if (text == null) {
      return null;
    }
    final trimmed = text.trim();
    return trimmed.isEmpty && !allowEmpty ? null : trimmed;
  }

  Future<void> _addText(Offset world) async {
    final text = await _askText(AppLocalizations.of(context).boardToolText);
    if (text == null || !mounted) {
      return;
    }
    final fontSize = (_textPixels / _scale).clamp(8, 200).toDouble();
    _create(
      BoardText(
        x: world.dx,
        y: world.dy - fontSize * 0.65,
        width: null,
        text: text,
        fontSize: fontSize,
        color: _color,
      ),
    );
  }

  Future<void> _addNote(Offset world) async {
    final text = await _askText(
      AppLocalizations.of(context).boardToolNote,
      allowEmpty: true,
    );
    if (text == null || !mounted) {
      return;
    }
    _create(
      BoardNote(
        rect: Rect.fromCenter(
          center: world,
          width: _noteSize,
          height: _noteSize,
        ),
        text: text,
        color: _noteColor,
      ),
    );
  }

  Future<void> _addComment(Offset world) async {
    final text = await _askText(AppLocalizations.of(context).boardCommentNew);
    if (text == null || !mounted) {
      return;
    }
    _create(
      BoardComment(
        position: world,
        text: text,
        resolved: false,
        replies: const [],
      ),
    );
  }

  /// "Save as knowledge" on a selected note: asks for kind and title, then the server creates the entry.
  Future<void> _saveSelectedAsKnowledge() async {
    final element = _element(_selected);
    final save = widget.editor?.saveAsKnowledge;
    if (element == null || save == null || element.data is! BoardNote) {
      return;
    }
    final note = element.data as BoardNote;
    await showSaveTextAsKnowledgeSheet(
      context,
      preview: note.text,
      save: (kind, title) => save(element.id, kind, title),
    );
  }

  Future<void> _editSelected() async {
    final element = _element(_selected);
    final l10n = AppLocalizations.of(context);
    switch (element?.data) {
      case BoardNote(:final text) || BoardText(:final text):
        final isNote = element!.data is BoardNote;
        final changed = await _askText(
          isNote ? l10n.boardToolNote : l10n.boardToolText,
          initial: text,
          allowEmpty: isNote,
        );
        if (changed == null || changed == text || !mounted) {
          return;
        }
        final data = element.data;
        final updated = switch (data) {
          BoardNote(:final rect, :final color) => BoardNote(
            rect: rect,
            text: changed,
            color: color,
          ),
          BoardText(
            :final x,
            :final y,
            :final width,
            :final fontSize,
            :final color,
          ) =>
            BoardText(
              x: x,
              y: y,
              width: width,
              text: changed,
              fontSize: fontSize,
              color: color,
            ),
          _ => data,
        };
        _commit(
          _Change(
            [
              BoardUpdateOp(element.id, {'text': changed}),
            ],
            {element.id: updated},
          ),
          undo: _Change(
            [
              BoardUpdateOp(element.id, {'text': text}),
            ],
            {element.id: data},
          ),
        );
      default:
        break;
    }
  }

  void _bringToFront() {
    final element = _element(_selected);
    final board = _board;
    if (element == null || board == null) {
      return;
    }
    final top = board.elements.fold<int>(0, (max, e) => math.max(max, e.z));
    setState(() {
      _board = BoardSnapshot(
        version: board.version,
        elements: [
          for (final e in board.elements)
            e.id == element.id
                ? BoardElement(
                    id: e.id,
                    z: top + 1,
                    data: e.data,
                    createdBy: e.createdBy,
                    updatedAt: e.updatedAt,
                  )
                : e,
        ],
      );
    });
    final editor = widget.editor;
    if (editor != null) {
      final change = _Change([
        BoardUpdateOp(element.id, {'z': 'front'}),
      ], const {});
      _queue = _queue.then((_) => _send(editor, change));
    }
  }

  Future<void> _openComment(BoardElement element) async {
    final comment = element.data;
    if (comment is! BoardComment) {
      return;
    }
    final action = await showModalBottomSheet<CommentAction>(
      context: context,
      isScrollControlled: true,
      builder: (_) =>
          CommentSheet(element: element, comment: comment, editable: _editable),
    );
    if (!mounted || action == null) {
      return;
    }
    switch (action) {
      case CommentReply(:final text):
        _commit(_Change([BoardReplyOp(element.id, text)], const {}));
      case CommentResolve(:final resolved):
        final updated = BoardComment(
          position: comment.position,
          text: comment.text,
          resolved: resolved,
          replies: comment.replies,
        );
        _commit(
          _Change(
            [
              BoardUpdateOp(element.id, {'resolved': resolved}),
            ],
            {element.id: updated},
          ),
          undo: _Change(
            [
              BoardUpdateOp(element.id, {'resolved': comment.resolved}),
            ],
            {element.id: comment},
          ),
        );
      case CommentDelete():
        _delete([element]);
    }
  }

  Future<void> _addImages() async {
    final editor = widget.editor;
    if (editor == null) {
      return;
    }
    final files = await editor.pickPhotos(context);
    if (files.isEmpty || !mounted) {
      return;
    }
    final messenger = ScaffoldMessenger.of(context);
    final l10n = AppLocalizations.of(context);
    final center = _toWorld(_viewport.center(Offset.zero));
    setState(() => _uploading += files.length);
    var offsetX = 0.0;
    for (final file in files) {
      try {
        final natural = await _imageSize(file.bytes);
        final size = fitBoardImage(natural.width, natural.height);
        final path = boardImagePath(
          file.name,
          DateTime.now(),
          newBoardId().substring(0, 8),
        );
        final stored = await editor.upload(path, file.bytes);
        if (!mounted) {
          return;
        }
        _create(
          BoardImage(
            rect: Rect.fromLTWH(
              (center.dx - size.width / 2 + offsetX).roundToDouble(),
              (center.dy - size.height / 2).roundToDouble(),
              size.width,
              size.height,
            ),
            fileId: stored.id,
            path: stored.path,
          ),
        );
        offsetX += size.width + 24;
      } on OrcaException catch (error) {
        messenger.showSnackBar(
          SnackBar(
            content: Text(
              '${l10n.boardUploadFailed(file.name)} ${localizedErrorText(l10n, error)}',
            ),
          ),
        );
      } finally {
        if (mounted) {
          setState(() => _uploading--);
        }
      }
    }
  }

  static Future<Size> _imageSize(Uint8List bytes) async {
    try {
      final codec = await ui.instantiateImageCodec(bytes);
      final frame = await codec.getNextFrame();
      final size = Size(
        frame.image.width.toDouble(),
        frame.image.height.toDouble(),
      );
      frame.image.dispose();
      codec.dispose();
      return size;
    } on Exception {
      return const Size(480, 320);
    }
  }

  /// Scales and moves the view so that [content] (board coordinates) fits.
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
    final dx =
        (_viewport.width - content.width * scale) / 2 - content.left * scale;
    final dy =
        (_viewport.height - content.height * scale) / 2 - content.top * scale;
    _transform.value = Matrix4.identity()
      ..translateByDouble(dx, dy, 0, 1)
      ..scaleByDouble(scale, scale, 1, 1);
  }

  Rect _fitArea(BoardSnapshot board) =>
      board.bounds?.inflate(_margin) ??
      Rect.fromCenter(
        center: Offset.zero,
        width: _viewport.width,
        height: _viewport.height,
      );

  // ------------------------------------------------------------------ Build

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
    final empty = board.elements.isEmpty;
    if (empty && !_editable) {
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
    final dark = Theme.of(context).brightness == Brightness.dark;
    final pixelRatio = MediaQuery.devicePixelRatioOf(context);
    final canvas = LayoutBuilder(
      builder: (context, constraints) {
        final resized = _viewport != constraints.biggest;
        _viewport = constraints.biggest;
        if (!_fitted) {
          _fitted = true;
          _inBuild = true;
          _fit(_fitArea(board));
          _inBuild = false;
          _built = null;
        }
        if (_built == null || resized) {
          _updateBuilt();
        }
        final built = _built!;
        final world = Stack(
          clipBehavior: Clip.none,
          children: [
            const SizedBox.shrink(),
            for (final element in board.ordered)
              if (!_hidden.contains(element.id))
                if ((_preview[element.id] ?? element.data).bounds.overlaps(
                  built,
                ))
                  BoardElementView(
                    key: ValueKey(element.id),
                    element: _preview[element.id] == null
                        ? element
                        : BoardElement(
                            id: element.id,
                            z: element.z,
                            data: _preview[element.id]!,
                            createdBy: element.createdBy,
                            updatedAt: element.updatedAt,
                          ),
                    dark: dark,
                    scale: _builtScale,
                    pixelRatio: pixelRatio,
                    imageBytes: widget.imageBytes,
                  ),
          ],
        );
        final comments = [
          for (final element in board.ordered)
            if (element.data case final BoardComment comment)
              if (comment.position.dx >= built.left &&
                  comment.position.dx <= built.right &&
                  comment.position.dy >= built.top &&
                  comment.position.dy <= built.bottom)
                comment,
        ];
        return Listener(
          onPointerDown: (event) {
            _pointers++;
            if (_pointers == 1) {
              _down = event.localPosition;
              _multiTouch = false;
            } else {
              _multiTouch = true;
            }
          },
          onPointerSignal: _onPointerSignal,
          onPointerUp: (_) => _pointerGone(),
          onPointerCancel: (_) => _pointerGone(),
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            // A tap needs its position on the board; a screen reader's tap in the middle would place things there.
            excludeFromSemantics: true,
            onTapUp: _onTapUp,
            onScaleStart: _onScaleStart,
            onScaleUpdate: _onScaleUpdate,
            onScaleEnd: _onScaleEnd,
            child: ColoredBox(
              color: dark ? const Color(0xFF16191D) : const Color(0xFFFBFBFA),
              child: ClipRect(
                child: Stack(
                  children: [
                    Positioned(
                      left: 0,
                      top: 0,
                      child: AnimatedBuilder(
                        animation: _transform,
                        builder: (context, child) => Transform(
                          transform: _transform.value,
                          child: child,
                        ),
                        child: RepaintBoundary(child: world),
                      ),
                    ),
                    Positioned.fill(
                      child: IgnorePointer(
                        child: CustomPaint(
                          painter: _DraftPainter(
                            draft: _draft,
                            transform: _transform,
                            dark: dark,
                          ),
                        ),
                      ),
                    ),
                    Positioned.fill(
                      child: IgnorePointer(
                        child: AnimatedBuilder(
                          animation: _transform,
                          builder: (context, _) => Stack(
                            clipBehavior: Clip.none,
                            children: [
                              for (final comment in comments)
                                Positioned(
                                  left: _toScreen(comment.position).dx,
                                  top: _toScreen(comment.position).dy - 32,
                                  child: CommentPin(comment: comment),
                                ),
                              ?_selectionFrame(board, colors),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
    final selected = _element(_selected);
    return Column(
      children: [
        Expanded(
          child: Stack(
            children: [
              Positioned.fill(child: canvas),
              if (empty)
                Positioned.fill(
                  child: IgnorePointer(
                    child: Center(
                      child: Padding(
                        padding: const EdgeInsets.all(32),
                        child: Text(
                          l10n.boardEmptyEditable,
                          textAlign: TextAlign.center,
                          style: TextStyle(color: colors.mutedForeground),
                        ),
                      ),
                    ),
                  ),
                ),
              if (selected != null && _tool == BoardTool.select)
                Positioned(
                  left: 8,
                  right: 8,
                  top: 8,
                  child: _SelectionBar(
                    element: selected,
                    onEdit: () => unawaited(_editSelected()),
                    onOpenKnowledge: widget.onOpenKnowledge == null
                        ? null
                        : (card) => widget.onOpenKnowledge!(card),
                    onSaveKnowledge: widget.editor?.saveAsKnowledge == null
                        ? null
                        : () => unawaited(_saveSelectedAsKnowledge()),
                    onFront: _bringToFront,
                    onDelete: () => _delete([selected]),
                    onDone: () => setState(() => _selected = null),
                  ),
                ),
              if (!_editable)
                Positioned(
                  left: 12,
                  right: 64,
                  bottom: 12,
                  child: Text(
                    l10n.boardReadOnlyHint,
                    style: TextStyle(
                      color: colors.mutedForeground,
                      fontSize: 12,
                    ),
                  ),
                ),
              Positioned(
                right: 12,
                bottom: 12,
                child: FloatingActionButton.small(
                  heroTag: null,
                  tooltip: l10n.boardFit,
                  onPressed: () => _fit(_fitArea(board)),
                  child: const Icon(Icons.fit_screen),
                ),
              ),
            ],
          ),
        ),
        if (_editable)
          BoardToolbar(
            tool: _tool,
            shape: _shape,
            color: _color,
            noteColor: _noteColor,
            size: _size,
            canUndo: _undo.isNotEmpty,
            uploading: _uploading > 0,
            onTool: (tool) => setState(() {
              _tool = tool;
              if (tool.isShape) {
                _shape = tool;
              }
              if (tool != BoardTool.select) {
                _selected = null;
              }
            }),
            onColor: (color) => setState(() => _color = color),
            onNoteColor: (color) => setState(() => _noteColor = color),
            onSize: (size) => setState(() => _size = size),
            onImage: () => unawaited(_addImages()),
            onUndo: _undoLast,
          ),
      ],
    );
  }

  /// Mouse wheel (tablets with a mouse, emulators): zooms around the pointer.
  void _onPointerSignal(PointerSignalEvent event) {
    if (event is! PointerScrollEvent) {
      return;
    }
    final scale = _scale;
    final next = (scale * math.exp(-event.scrollDelta.dy * 0.002)).clamp(
      boardMinScale,
      boardMaxScale,
    );
    final factor = next / scale;
    final at = event.localPosition;
    _transform.value = Matrix4.identity()
      ..translateByDouble(at.dx, at.dy, 0, 1)
      ..scaleByDouble(factor, factor, 1, 1)
      ..translateByDouble(-at.dx, -at.dy, 0, 1)
      ..multiply(_transform.value);
  }

  void _pointerGone() {
    _pointers = math.max(0, _pointers - 1);
    if (_pointers == 0) {
      _multiTouch = false;
      _down = null;
    }
  }

  /// Frame around the selected element, in screen coordinates.
  Widget? _selectionFrame(BoardSnapshot board, OrcaColors colors) {
    final element = _element(_selected);
    if (element == null || _tool != BoardTool.select) {
      return null;
    }
    final data = _preview[element.id] ?? element.data;
    final box = MatrixUtils.transformRect(
      _transform.value,
      data.bounds,
    ).inflate(6);
    return Positioned.fromRect(
      rect: box,
      child: DecoratedBox(
        decoration: BoxDecoration(
          border: Border.all(color: colors.primary, width: 2),
          borderRadius: BorderRadius.circular(4),
        ),
      ),
    );
  }
}

/// Bar above the board while an element is selected: what it is, edit, to front, delete, done.
class _SelectionBar extends StatelessWidget {
  const _SelectionBar({
    required this.element,
    required this.onEdit,
    required this.onOpenKnowledge,
    required this.onSaveKnowledge,
    required this.onFront,
    required this.onDelete,
    required this.onDone,
  });

  final BoardElement element;
  final VoidCallback onEdit;
  final ValueChanged<BoardKnowledge>? onOpenKnowledge;

  /// "Save as knowledge" for notes; `null` where it is not offered.
  final VoidCallback? onSaveKnowledge;
  final VoidCallback onFront;
  final VoidCallback onDelete;
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final kind = switch (element.data) {
      BoardStroke() => l10n.boardKindStroke,
      BoardShape() => l10n.boardKindShape,
      BoardText() => l10n.boardKindText,
      BoardNote() => l10n.boardKindNote,
      BoardImage() => l10n.boardKindImage,
      BoardComment() => l10n.boardComment,
      BoardKnowledge() => l10n.boardKindKnowledge,
    };
    final editable = element.data is BoardNote || element.data is BoardText;
    return Material(
      key: const ValueKey('board-selection'),
      color: colors.card,
      elevation: 3,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
        child: Row(
          children: [
            Expanded(
              child: Text(
                kind,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
            if (editable)
              IconButton(
                key: const ValueKey('board-edit'),
                tooltip: l10n.boardEditText,
                onPressed: onEdit,
                icon: const Icon(Icons.edit_note),
              ),
            if (element.data case final BoardKnowledge card)
              if (onOpenKnowledge != null)
                IconButton(
                  key: const ValueKey('board-open-knowledge'),
                  tooltip: l10n.boardOpenKnowledge,
                  onPressed: () => onOpenKnowledge!(card),
                  icon: const Icon(Icons.open_in_new),
                ),
            if (element.data is BoardNote && onSaveKnowledge != null)
              IconButton(
                key: const ValueKey('board-save-knowledge'),
                tooltip: l10n.boardSaveAsKnowledge,
                onPressed: onSaveKnowledge,
                icon: const Icon(Icons.lightbulb_outline),
              ),
            IconButton(
              key: const ValueKey('board-front'),
              tooltip: l10n.boardBringFront,
              onPressed: onFront,
              icon: const Icon(Icons.flip_to_front),
            ),
            IconButton(
              key: const ValueKey('board-delete-element'),
              tooltip: l10n.boardDeleteElement,
              color: colors.destructive,
              onPressed: onDelete,
              icon: const Icon(Icons.delete_outline),
            ),
            IconButton(
              tooltip: l10n.boardDeselect,
              onPressed: onDone,
              icon: const Icon(Icons.close),
            ),
          ],
        ),
      ),
    );
  }
}

/// Draws the stroke or shape being drawn, in screen coordinates.
class _DraftPainter extends CustomPainter {
  _DraftPainter({
    required this.draft,
    required this.transform,
    required this.dark,
  }) : super(repaint: Listenable.merge([draft, transform]));

  final ValueNotifier<BoardElementData?> draft;
  final TransformationController transform;
  final bool dark;

  @override
  void paint(Canvas canvas, Size size) {
    final data = draft.value;
    if (data == null) {
      return;
    }
    canvas
      ..save()
      ..transform(transform.value.storage);
    paintBoardShape(canvas, data, dark: dark);
    canvas.restore();
  }

  @override
  bool shouldRepaint(_DraftPainter oldDelegate) =>
      oldDelegate.draft != draft ||
      oldDelegate.transform != transform ||
      oldDelegate.dark != dark;
}

/// Asks for the text of a note, text or comment.
class _TextDialog extends StatefulWidget {
  const _TextDialog({required this.title, required this.initial});

  final String title;
  final String initial;

  @override
  State<_TextDialog> createState() => _TextDialogState();
}

class _TextDialogState extends State<_TextDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initial,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return AlertDialog(
      title: Text(widget.title),
      content: TextField(
        key: const ValueKey('board-text-input'),
        controller: _controller,
        autofocus: true,
        minLines: 2,
        maxLines: 8,
        maxLength: 10000,
        buildCounter: (
          _, {
          required currentLength,
          required isFocused,
          maxLength,
        }) => null,
        decoration: InputDecoration(hintText: l10n.boardTextHint),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.cancel),
        ),
        FilledButton(
          key: const ValueKey('board-text-save'),
          onPressed: () => Navigator.of(context).pop(_controller.text),
          child: Text(l10n.boardSave),
        ),
      ],
    );
  }
}
