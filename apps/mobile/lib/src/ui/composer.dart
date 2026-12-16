import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/mentions.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Maximum length of a message (`MESSAGE_MAX_LENGTH` on the server).
const int messageMaxLength = 10000;

/// At most this many files per message (`MESSAGE_FILES_MAX` on the server).
const int messageFilesMax = 10;

/// Input field with @mention completion (FR-MOB-05). The suggestions come from the server.
class Composer extends StatefulWidget {
  const Composer({
    required this.candidates,
    required this.onSend,
    this.hintText,
    this.status,
    this.onPickFiles,
    super.key,
  });

  final List<MentionCandidate> candidates;

  /// Placeholder text; `null` uses the default hint.
  final String? hintText;

  /// Short note below the field, e.g. “Connected live”.
  final String? status;

  /// Sends the trimmed text with the attached files. If it throws, the field shows the error. `null`: sending is
  /// disabled.
  final Future<void> Function(String body, List<PendingFile> files)? onSend;

  /// Picks photos or files (camera, gallery); without it there is no "Photo" button.
  final Future<List<PendingFile>> Function()? onPickFiles;

  @override
  State<Composer> createState() => _ComposerState();
}

class _ComposerState extends State<Composer> {
  final TextEditingController _text = TextEditingController();
  final FocusNode _focus = FocusNode();
  bool _sending = false;
  String? _error;
  final List<PendingFile> _files = [];

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  MentionQuery? get _activeQuery {
    final selection = _text.selection;
    if (!selection.isValid || !selection.isCollapsed) {
      return null;
    }
    return activeMentionQuery(_text.text, selection.baseOffset);
  }

  void _pick(MentionQuery query, MentionCandidate candidate) {
    final result = applyMentionCandidate(_text.text, query, candidate.handle);
    _text.value = TextEditingValue(
      text: result.text,
      selection: TextSelection.collapsed(offset: result.cursor),
    );
    setState(() {});
  }

  /// Inserts an `@` at the cursor position so that the suggestions appear.
  void _insertAt() {
    final selection = _text.selection;
    final offset = selection.isValid ? selection.baseOffset : _text.text.length;
    final before = _text.text.substring(0, offset);
    final prefix =
        before.isEmpty || before.endsWith(' ') || before.endsWith('\n')
        ? '@'
        : ' @';
    _text.value = TextEditingValue(
      text: before + prefix + _text.text.substring(offset),
      selection: TextSelection.collapsed(offset: offset + prefix.length),
    );
    _focus.requestFocus();
    setState(() {});
  }

  Future<void> _send() async {
    final send = widget.onSend;
    if (send == null) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    final body = _text.text.trim();
    if (body.isEmpty && _files.isEmpty) {
      setState(() => _error = l10n.composerEmpty);
      return;
    }
    if (body.length > messageMaxLength) {
      setState(() => _error = l10n.composerTooLong(messageMaxLength));
      return;
    }
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await send(body, List<PendingFile>.unmodifiable(_files));
      if (mounted) {
        _text.clear();
        _files.clear();
      }
    } on Object catch (error) {
      if (mounted) {
        setState(
          () => _error = error is OrcaException
              ? localizedErrorText(l10n, error)
              : error.toString(),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _sending = false);
      }
    }
  }

  Future<void> _pickFiles() async {
    final pick = widget.onPickFiles;
    if (pick == null) {
      return;
    }
    try {
      final picked = await pick();
      if (!mounted || picked.isEmpty) {
        return;
      }
      setState(() {
        final room = messageFilesMax - _files.length;
        _files.addAll(picked.take(room));
        _error = picked.length > room
            ? AppLocalizations.of(context).composerTooManyFiles(messageFilesMax)
            : null;
      });
    } on Object catch (error) {
      if (mounted) {
        setState(() => _error = error.toString());
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final query = _activeQuery;
    final suggestions = query == null
        ? const <MentionCandidate>[]
        : filterMentionCandidates(widget.candidates, query.query);
    final colors = OrcaColors.of(context);
    final canSend =
        !_sending &&
        widget.onSend != null &&
        (_text.text.trim().isNotEmpty || _files.isNotEmpty);
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (suggestions.isNotEmpty)
              Container(
                margin: const EdgeInsets.only(bottom: 6),
                constraints: const BoxConstraints(maxHeight: 220),
                decoration: BoxDecoration(
                  color: colors.card,
                  border: Border.all(color: colors.border),
                  borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
                ),
                child: ListView(
                  shrinkWrap: true,
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  children: [
                    for (final candidate in suggestions)
                      ListTile(
                        key: Key('mention-${candidate.handle}'),
                        dense: true,
                        leading: Icon(switch (candidate.kind) {
                          MentionKind.agent => Icons.smart_toy_outlined,
                          MentionKind.team => Icons.groups_outlined,
                          MentionKind.user => Icons.person_outline,
                        }, size: 20),
                        title: Text('@${candidate.handle}'),
                        subtitle: Text(
                          candidate.detail == null
                              ? candidate.label
                              : '${candidate.label} · ${candidate.detail}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                        onTap: () => _pick(query!, candidate),
                      ),
                  ],
                ),
              ),
            DecoratedBox(
              decoration: BoxDecoration(
                color: colors.field,
                border: Border.all(color: colors.input),
                borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_files.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(10, 10, 10, 0),
                      child: Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          for (var index = 0; index < _files.length; index++)
                            InputChip(
                              key: Key('pending-file-$index'),
                              avatar: const Icon(
                                Icons.image_outlined,
                                size: 16,
                              ),
                              label: ConstrainedBox(
                                constraints: const BoxConstraints(
                                  maxWidth: 160,
                                ),
                                child: Text(
                                  _files[index].name,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                              deleteIcon: const Icon(Icons.close, size: 16),
                              deleteButtonTooltipMessage: 'Entfernen',
                              onDeleted: _sending
                                  ? null
                                  : () =>
                                        setState(() => _files.removeAt(index)),
                            ),
                        ],
                      ),
                    ),
                  TextField(
                    key: const Key('composer-field'),
                    controller: _text,
                    focusNode: _focus,
                    minLines: 1,
                    maxLines: 6,
                    maxLength: messageMaxLength,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: InputDecoration(
                      hintText: widget.hintText ?? l10n.composerHint,
                      hintMaxLines: 2,
                      filled: false,
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                      contentPadding: const EdgeInsets.fromLTRB(14, 12, 14, 4),
                      counterText: '',
                    ),
                    onChanged: (_) => setState(() {}),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 0, 8, 8),
                    child: Row(
                      children: [
                        TextButton.icon(
                          key: const Key('mention-button'),
                          onPressed: widget.onSend == null ? null : _insertAt,
                          style: TextButton.styleFrom(
                            foregroundColor: colors.foreground,
                          ),
                          icon: const Icon(Icons.alternate_email, size: 18),
                          label: Text(l10n.composerMention),
                        ),
                        if (widget.onPickFiles != null)
                          TextButton.icon(
                            key: const Key('file-button'),
                            onPressed: widget.onSend == null || _sending
                                ? null
                                : _pickFiles,
                            style: TextButton.styleFrom(
                              foregroundColor: colors.foreground,
                            ),
                            icon: const Icon(
                              Icons.add_photo_alternate_outlined,
                              size: 18,
                            ),
                            label: Text(l10n.composerPhoto),
                          ),
                        const Spacer(),
                        FilledButton(
                          key: const Key('send-button'),
                          onPressed: canSend ? _send : null,
                          style: FilledButton.styleFrom(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 16,
                              vertical: 8,
                            ),
                            minimumSize: const Size(0, 36),
                          ),
                          child: _sending
                              ? SizedBox(
                                  height: 18,
                                  width: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: colors.primaryForeground,
                                  ),
                                )
                              : Text(l10n.composerSend),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  _error!,
                  style: TextStyle(color: colors.destructive, fontSize: 12),
                ),
              ),
            if (widget.status != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  widget.status!,
                  textAlign: TextAlign.right,
                  style: TextStyle(color: colors.mutedForeground, fontSize: 12),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
