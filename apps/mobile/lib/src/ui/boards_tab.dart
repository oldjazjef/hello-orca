import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/board_view.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/knowledge_detail_screen.dart';
import 'package:orca_mobile/src/ui/photo_picker.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// The board tab: a bar with the open board (switch, create, rename, delete) above the board itself, where the
/// person draws and places notes, text, images and comments. In a read-only project the bar only switches boards and
/// the board can only be looked at.
class BoardsTab extends StatefulWidget {
  const BoardsTab({
    required this.chat,
    required this.workspaceId,
    required this.projectId,
    super.key,
  });

  final ProjectChatController chat;
  final String workspaceId;
  final String projectId;

  @override
  State<BoardsTab> createState() => _BoardsTabState();
}

class _BoardsTabState extends State<BoardsTab> {
  List<BoardSummary>? _boards;
  String? _currentId;
  OrcaException? _error;
  late int _revision = widget.chat.boardsRevision;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(BoardsTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.chat.boardsRevision != _revision) {
      _revision = widget.chat.boardsRevision;
      unawaited(_load());
    }
  }

  BoardSummary? get _current =>
      _boards?.where((board) => board.id == _currentId).firstOrNull;

  Future<void> _load() async {
    try {
      final boards = await widget.chat.api.listBoards(
        widget.workspaceId,
        widget.projectId,
      );
      if (!mounted) {
        return;
      }
      setState(() {
        _boards = boards;
        _error = null;
        if (!boards.any((board) => board.id == _currentId)) {
          _currentId = boards.firstOrNull?.id;
        }
      });
    } on OrcaException catch (error) {
      if (mounted) {
        setState(() => _error = error);
      }
    }
  }

  /// Opens the entry of a knowledge card; the entry screen loads the current text and state.
  void _openKnowledge(BoardKnowledge card) {
    unawaited(
      openKnowledgeEntryById(
        context,
        ApiKnowledgeRepository(
          api: widget.chat.api,
          workspaceId: widget.workspaceId,
          projectId: widget.projectId,
        ),
        entryId: card.entryId,
        kind: card.entryKind,
        status: KnowledgeStatus.approved,
        title: card.title,
        readOnly: widget.chat.readOnly,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final error = _error;
    final current = _current;
    if (error != null && _boards == null) {
      return ErrorRetry(
        message: localizedErrorText(l10n, error),
        onRetry: () => unawaited(_load()),
      );
    }
    if (current == null) {
      return const Center(child: CircularProgressIndicator());
    }
    return Column(
      children: [
        _BoardBar(
          name: current.name,
          count: _boards?.length ?? 1,
          onTap: () => unawaited(_openMenu()),
        ),
        Expanded(
          child: BoardView(
            key: ValueKey('board-${current.id}'),
            load: () => widget.chat.api.getBoard(
              widget.workspaceId,
              widget.projectId,
              current.id,
            ),
            changes: (since) => widget.chat.api.boardChanges(
              widget.workspaceId,
              widget.projectId,
              current.id,
              since,
            ),
            imageBytes: widget.chat.boardImageBytes,
            onOpenKnowledge: _openKnowledge,
            liveVersion: widget.chat.boardVersionOf(current.id),
            editor: widget.chat.readOnly
                ? null
                : BoardEditor(
                    send: (ops) => widget.chat.api.boardOps(
                      widget.workspaceId,
                      widget.projectId,
                      current.id,
                      ops,
                    ),
                    pickPhotos: (context) => pickPhotos(context),
                    upload: (path, bytes) => widget.chat.api.uploadFile(
                      widget.workspaceId,
                      widget.projectId,
                      path: path,
                      bytes: bytes,
                    ),
                    saveAsKnowledge: (elementId, kind, title) =>
                        widget.chat.api.knowledgeFromBoardElement(
                          widget.workspaceId,
                          widget.projectId,
                          boardId: current.id,
                          elementId: elementId,
                          kind: kind,
                          title: title,
                        ),
                  ),
          ),
        ),
      ],
    );
  }

  /// Sheet with all boards and, unless read only, the actions for the open board.
  Future<void> _openMenu() async {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final boards = _boards ?? const <BoardSummary>[];
    final current = _current;
    final readOnly = widget.chat.readOnly;
    final action = await showModalBottomSheet<_MenuAction>(
      context: context,
      isScrollControlled: true,
      builder: (sheetContext) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.7,
          ),
          child: ListView(
            shrinkWrap: true,
            children: [
              ListTile(
                title: Text(
                  l10n.boardsHeading,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
              for (final board in boards)
                ListTile(
                  leading: Icon(
                    board.id == current?.id
                        ? Icons.check_circle
                        : Icons.dashboard_outlined,
                  ),
                  title: Text(board.name, overflow: TextOverflow.ellipsis),
                  trailing: Text(
                    '${board.elementCount}',
                    style: TextStyle(color: colors.mutedForeground),
                  ),
                  onTap: () => Navigator.of(sheetContext).pop(_Open(board.id)),
                ),
              if (!readOnly) ...[
                const Divider(),
                ListTile(
                  leading: const Icon(Icons.add),
                  title: Text(l10n.boardCreate),
                  onTap: () => Navigator.of(sheetContext).pop(const _Create()),
                ),
                if (current != null)
                  ListTile(
                    leading: const Icon(Icons.edit_outlined),
                    title: Text(l10n.boardRename),
                    onTap: () =>
                        Navigator.of(sheetContext).pop(_Rename(current)),
                  ),
                if (current != null && boards.length > 1)
                  ListTile(
                    leading: Icon(
                      Icons.delete_outline,
                      color: colors.destructive,
                    ),
                    title: Text(
                      l10n.boardDelete,
                      style: TextStyle(color: colors.destructive),
                    ),
                    onTap: () =>
                        Navigator.of(sheetContext).pop(_Delete(current)),
                  ),
              ],
            ],
          ),
        ),
      ),
    );
    if (!mounted || action == null) {
      return;
    }
    switch (action) {
      case _Open(:final boardId):
        setState(() => _currentId = boardId);
      case _Create():
        final name = await _askName(l10n.boardCreate, '');
        if (name != null) {
          await _run(() async {
            final board = await widget.chat.api.createBoard(
              widget.workspaceId,
              widget.projectId,
              name,
            );
            _currentId = board.id;
          });
        }
      case _Rename(:final board):
        final name = await _askName(l10n.boardRename, board.name);
        if (name != null && name != board.name) {
          await _run(
            () => widget.chat.api.renameBoard(
              widget.workspaceId,
              widget.projectId,
              board.id,
              name,
            ),
          );
        }
      case _Delete(:final board):
        if (await _confirmDelete(board)) {
          await _run(
            () => widget.chat.api.deleteBoard(
              widget.workspaceId,
              widget.projectId,
              board.id,
            ),
          );
        }
    }
  }

  /// Runs a change and reloads the list; errors appear as a snack bar.
  Future<void> _run(Future<void> Function() change) async {
    final messenger = ScaffoldMessenger.of(context);
    final l10n = AppLocalizations.of(context);
    try {
      await change();
    } on OrcaException catch (error) {
      messenger.showSnackBar(
        SnackBar(content: Text(localizedErrorText(l10n, error))),
      );
    }
    await _load();
  }

  Future<String?> _askName(String title, String initial) async {
    final l10n = AppLocalizations.of(context);
    final controller = TextEditingController(text: initial);
    final name = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(title),
        content: TextField(
          controller: controller,
          autofocus: true,
          maxLength: 80,
          decoration: InputDecoration(labelText: l10n.boardName),
          onSubmitted: (value) => Navigator.of(dialogContext).pop(value),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: Text(l10n.cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(controller.text),
            child: Text(l10n.boardSave),
          ),
        ],
      ),
    );
    controller.dispose();
    final trimmed = name?.trim() ?? '';
    return trimmed.isEmpty ? null : trimmed;
  }

  Future<bool> _confirmDelete(BoardSummary board) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.boardDeleteHeading),
        content: Text(l10n.boardDeleteBody(board.name)),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.boardDeleteConfirm),
          ),
        ],
      ),
    );
    return confirmed ?? false;
  }
}

/// Bar above the board: name of the open board; a tap opens the list.
class _BoardBar extends StatelessWidget {
  const _BoardBar({
    required this.name,
    required this.count,
    required this.onTap,
  });

  final String name;
  final int count;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Material(
      color: colors.card,
      child: InkWell(
        key: const ValueKey('board-picker'),
        onTap: onTap,
        child: Container(
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: colors.border)),
          ),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          child: Row(
            children: [
              const Icon(Icons.dashboard_outlined, size: 20),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  name,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
              ),
              Pill(label: l10n.boardCount(count)),
              const SizedBox(width: 4),
              const Icon(Icons.expand_more),
            ],
          ),
        ),
      ),
    );
  }
}

sealed class _MenuAction {
  const _MenuAction();
}

final class _Open extends _MenuAction {
  const _Open(this.boardId);
  final String boardId;
}

final class _Create extends _MenuAction {
  const _Create();
}

final class _Rename extends _MenuAction {
  const _Rename(this.board);
  final BoardSummary board;
}

final class _Delete extends _MenuAction {
  const _Delete(this.board);
  final BoardSummary board;
}
