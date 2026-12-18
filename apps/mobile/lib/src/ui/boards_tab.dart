import 'dart:async';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/board_view.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// What the boards tab needs from the server (the API client in the app, fakes in tests).
abstract interface class BoardsSource {
  Future<List<BoardInfo>> listBoards();
  Future<BoardInfo> createBoard(String name);
  Future<BoardInfo> renameBoard(String boardId, String name);
  Future<void> deleteBoard(String boardId);
  Future<BoardSnapshot> getBoard(String boardId);
  Future<BoardChanges> boardChanges(String boardId, int since);
  Future<Uint8List> imageBytes(String fileId);

  /// Newest version of a board reported live.
  int liveVersion(String boardId);
}

/// The last opened board per project, for this app session.
final Map<String, String> _openBoards = <String, String>{};

/// The project's boards: a bar with the open board's name (tap = switch, create, rename, delete) and the board below.
/// With [readOnly] (remote work off) the boards can only be switched.
class BoardsTab extends StatefulWidget {
  const BoardsTab({
    required this.projectId,
    required this.source,
    required this.readOnly,
    required this.listRevision,
    super.key,
  });

  final String projectId;
  final BoardsSource source;
  final bool readOnly;

  /// Changes when boards were created, renamed or deleted (live); the list reloads then.
  final int listRevision;

  @override
  State<BoardsTab> createState() => _BoardsTabState();
}

class _BoardsTabState extends State<BoardsTab> {
  List<BoardInfo>? _boards;
  String? _currentId;
  OrcaException? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(BoardsTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.listRevision != oldWidget.listRevision) {
      unawaited(_load());
    }
  }

  BoardInfo? get _current {
    for (final board in _boards ?? const <BoardInfo>[]) {
      if (board.id == _currentId) {
        return board;
      }
    }
    return null;
  }

  Future<void> _load() async {
    try {
      final boards = await widget.source.listBoards();
      if (!mounted) {
        return;
      }
      setState(() {
        _boards = boards;
        _error = null;
        final wanted = _currentId ?? _openBoards[widget.projectId];
        if (!boards.any((board) => board.id == wanted)) {
          _select(boards.isEmpty ? null : boards.first.id);
        } else {
          _currentId = wanted;
        }
      });
    } on OrcaException catch (error) {
      if (mounted) {
        setState(() => _error = error);
      }
    }
  }

  void _select(String? boardId) {
    _currentId = boardId;
    if (boardId != null) {
      _openBoards[widget.projectId] = boardId;
    }
  }

  void _showError(OrcaException error) {
    if (!mounted) {
      return;
    }
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(localizedErrorText(AppLocalizations.of(context), error)),
      ),
    );
  }

  Future<void> _openSheet() async {
    unawaited(_load());
    final action = await showModalBottomSheet<_SheetAction>(
      context: context,
      isScrollControlled: true,
      builder: (sheetContext) => _BoardsSheet(
        boards: _boards ?? const <BoardInfo>[],
        currentId: _currentId,
        readOnly: widget.readOnly,
      ),
    );
    if (!mounted || action == null) {
      return;
    }
    switch (action) {
      case _Pick(:final boardId):
        setState(() => _select(boardId));
      case _Create():
        await _create();
      case _Rename():
        await _rename();
      case _Delete():
        await _delete();
    }
  }

  Future<void> _create() async {
    final l10n = AppLocalizations.of(context);
    final name = await _askName(
      context,
      title: l10n.boardNew,
      label: l10n.boardNameLabel,
      action: l10n.boardCreate,
    );
    if (name == null) {
      return;
    }
    try {
      final board = await widget.source.createBoard(name);
      if (mounted) {
        setState(() {
          _boards = [...?_boards, board];
          _select(board.id);
        });
      }
    } on OrcaException catch (error) {
      _showError(error);
    }
  }

  Future<void> _rename() async {
    final current = _current;
    if (current == null) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    final name = await _askName(
      context,
      title: l10n.boardRename,
      label: l10n.boardNameLabel,
      action: l10n.boardSave,
      initial: current.name,
    );
    if (name == null || name == current.name) {
      return;
    }
    try {
      final board = await widget.source.renameBoard(current.id, name);
      if (mounted) {
        setState(() {
          _boards = [
            for (final entry in _boards ?? const <BoardInfo>[])
              entry.id == board.id ? board : entry,
          ];
        });
      }
    } on OrcaException catch (error) {
      _showError(error);
    }
  }

  Future<void> _delete() async {
    final current = _current;
    if (current == null) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.boardDeleteTitle),
        content: Text(l10n.boardDeleteBody(current.name, current.elementCount)),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.cancel),
          ),
          FilledButton(
            key: const ValueKey('board-delete-confirm'),
            style: FilledButton.styleFrom(
              backgroundColor: OrcaColors.of(dialogContext).destructive,
            ),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.boardDelete),
          ),
        ],
      ),
    );
    if (confirmed != true) {
      return;
    }
    try {
      await widget.source.deleteBoard(current.id);
      if (mounted) {
        setState(() {
          final rest = [
            for (final entry in _boards ?? const <BoardInfo>[])
              if (entry.id != current.id) entry,
          ];
          _boards = rest;
          _select(rest.isEmpty ? null : rest.first.id);
        });
      }
    } on OrcaException catch (error) {
      _showError(error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final error = _error;
    final boards = _boards;
    final currentId = _currentId;
    if (boards == null || currentId == null) {
      if (error != null) {
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(OrcaSizes.gap),
            child: Text(localizedErrorText(l10n, error)),
          ),
        );
      }
      return const Center(child: CircularProgressIndicator());
    }
    final current = _current;
    return Column(
      children: [
        Material(
          color: colors.card,
          child: InkWell(
            key: const ValueKey('board-picker'),
            onTap: () => unawaited(_openSheet()),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              child: Row(
                children: [
                  Icon(
                    Icons.layers_outlined,
                    size: 20,
                    color: colors.mutedForeground,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      current?.name ?? l10n.tabBoard,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontWeight: FontWeight.w600,
                        fontSize: 15,
                      ),
                    ),
                  ),
                  if (boards.length > 1)
                    Pill(label: l10n.boardCount(boards.length)),
                  const SizedBox(width: 6),
                  Icon(Icons.expand_more, color: colors.mutedForeground),
                ],
              ),
            ),
          ),
        ),
        Divider(height: 1, color: colors.border),
        Expanded(
          child: BoardView(
            key: ValueKey('board-$currentId'),
            load: () => widget.source.getBoard(currentId),
            changes: (since) => widget.source.boardChanges(currentId, since),
            imageBytes: widget.source.imageBytes,
            liveVersion: widget.source.liveVersion(currentId),
          ),
        ),
      ],
    );
  }
}

/// What the user picked in the boards sheet.
sealed class _SheetAction {
  const _SheetAction();
}

final class _Pick extends _SheetAction {
  const _Pick(this.boardId);

  final String boardId;
}

final class _Create extends _SheetAction {
  const _Create();
}

final class _Rename extends _SheetAction {
  const _Rename();
}

final class _Delete extends _SheetAction {
  const _Delete();
}

class _BoardsSheet extends StatelessWidget {
  const _BoardsSheet({
    required this.boards,
    required this.currentId,
    required this.readOnly,
  });

  final List<BoardInfo> boards;
  final String? currentId;
  final bool readOnly;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final navigator = Navigator.of(context);
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.8,
        ),
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(
              title: Text(
                l10n.boardChoose,
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
            for (final board in boards)
              ListTile(
                key: ValueKey('board-entry-${board.id}'),
                leading: Icon(
                  board.id == currentId
                      ? Icons.check_circle
                      : Icons.dashboard_outlined,
                  color: board.id == currentId ? colors.primary : null,
                ),
                title: Text(board.name, overflow: TextOverflow.ellipsis),
                subtitle: Text(l10n.boardElements(board.elementCount)),
                onTap: () => navigator.pop(_Pick(board.id)),
              ),
            if (readOnly)
              ListTile(
                leading: const Icon(Icons.lock_outline),
                title: Text(l10n.boardsReadOnly),
              )
            else ...[
              Divider(height: 1, color: colors.border),
              ListTile(
                key: const ValueKey('board-new'),
                leading: const Icon(Icons.add),
                title: Text(l10n.boardNew),
                onTap: () => navigator.pop(const _Create()),
              ),
              if (currentId != null) ...[
                ListTile(
                  key: const ValueKey('board-rename'),
                  leading: const Icon(Icons.edit_outlined),
                  title: Text(l10n.boardRename),
                  onTap: () => navigator.pop(const _Rename()),
                ),
                ListTile(
                  key: const ValueKey('board-delete'),
                  enabled: boards.length > 1,
                  leading: Icon(
                    Icons.delete_outline,
                    color: boards.length > 1 ? colors.destructive : null,
                  ),
                  title: Text(
                    l10n.boardDelete,
                    style: TextStyle(
                      color: boards.length > 1 ? colors.destructive : null,
                    ),
                  ),
                  subtitle: boards.length > 1
                      ? null
                      : Text(l10n.boardLastCannotBeDeleted),
                  onTap: () => navigator.pop(const _Delete()),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

/// Asks for a board name; `null` when cancelled.
Future<String?> _askName(
  BuildContext context, {
  required String title,
  required String label,
  required String action,
  String initial = '',
}) => showDialog<String>(
  context: context,
  builder: (dialogContext) =>
      _NameDialog(title: title, label: label, action: action, initial: initial),
);

class _NameDialog extends StatefulWidget {
  const _NameDialog({
    required this.title,
    required this.label,
    required this.action,
    required this.initial,
  });

  final String title;
  final String label;
  final String action;
  final String initial;

  @override
  State<_NameDialog> createState() => _NameDialogState();
}

class _NameDialogState extends State<_NameDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initial,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _controller.text.trim();
    if (name.isNotEmpty) {
      Navigator.of(context).pop(name);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return AlertDialog(
      title: Text(widget.title),
      content: TextField(
        key: const ValueKey('board-name-field'),
        controller: _controller,
        autofocus: true,
        maxLength: boardNameMax,
        decoration: InputDecoration(labelText: widget.label),
        onSubmitted: (_) => _submit(),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.cancel),
        ),
        ValueListenableBuilder<TextEditingValue>(
          valueListenable: _controller,
          builder: (context, value, _) => FilledButton(
            key: const ValueKey('board-name-submit'),
            onPressed: value.text.trim().isEmpty ? null : _submit,
            child: Text(widget.action),
          ),
        ),
      ],
    );
  }
}
