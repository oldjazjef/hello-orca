import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/mentions.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/references_view.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Maximum length of a message (`MESSAGE_MAX_LENGTH` on the server).
const int messageMaxLength = 10000;

/// At most this many files per message (`MESSAGE_FILES_MAX` on the server).
const int messageFilesMax = 10;

/// Input field with @mention completion (FR-MOB-05): people, teams and agents, and `@ref:`, `@board:`, `@job:` for
/// references, boards and jobs. The suggestions come from the server.
class Composer extends StatefulWidget {
  const Composer({
    required this.candidates,
    required this.onSend,
    this.contextCandidates = const <ContextMentionCandidate>[],
    this.onFocus,
    this.hintText,
    this.status,
    this.onPickFiles,
    super.key,
  });

  final List<MentionCandidate> candidates;

  /// References, boards and jobs for `@ref:`, `@board:`, `@job:`.
  final List<ContextMentionCandidate> contextCandidates;

  /// Called when the field gets focus, e.g. to reload the suggestions.
  final VoidCallback? onFocus;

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
  void initState() {
    super.initState();
    _focus.addListener(_onFocusChange);
  }

  void _onFocusChange() {
    if (_focus.hasFocus) {
      widget.onFocus?.call();
    }
  }

  @override
  void dispose() {
    _focus.removeListener(_onFocusChange);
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

  void _pick(MentionQuery query, MentionSuggestion suggestion) {
    final result = applyMentionSuggestion(_text.text, query, suggestion);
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
        ? const <MentionSuggestion>[]
        : mentionSuggestions(
            query,
            widget.candidates,
            widget.contextCandidates,
          );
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
                clipBehavior: Clip.antiAlias,
                child: Material(
                  type: MaterialType.transparency,
                  child: ListView(
                    shrinkWrap: true,
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    children: [
                      for (final suggestion in suggestions)
                        ListTile(
                          key: Key('mention-${suggestion.token}'),
                          dense: true,
                          leading: Icon(_suggestionIcon(suggestion), size: 20),
                          title: Text('@${suggestion.token}'),
                          subtitle: Text(
                            _suggestionSubtitle(l10n, suggestion),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                          onTap: () => _pick(query!, suggestion),
                        ),
                    ],
                  ),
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

IconData _contextIcon(ContextMentionKind kind) => switch (kind) {
  ContextMentionKind.ref => Icons.bookmark_outline,
  ContextMentionKind.board => Icons.dashboard_outlined,
  ContextMentionKind.job => Icons.account_tree_outlined,
};

IconData _suggestionIcon(MentionSuggestion suggestion) => switch (suggestion) {
  PersonSuggestion(:final candidate) => switch (candidate.kind) {
    MentionKind.agent => Icons.smart_toy_outlined,
    MentionKind.team => Icons.groups_outlined,
    MentionKind.user => Icons.person_outline,
  },
  CategorySuggestion(:final kind) => _contextIcon(kind),
  ContextSuggestion(:final candidate) => _contextIcon(candidate.kind),
};

String _contextKindLabel(AppLocalizations l10n, ContextMentionKind kind) =>
    switch (kind) {
      ContextMentionKind.ref => l10n.composerContextRef,
      ContextMentionKind.board => l10n.composerContextBoard,
      ContextMentionKind.job => l10n.composerContextJob,
    };

/// Second line of a suggestion: name and help text in the app's language.
String _suggestionSubtitle(
  AppLocalizations l10n,
  MentionSuggestion suggestion,
) => switch (suggestion) {
  PersonSuggestion(:final candidate) =>
    candidate.detail == null
        ? candidate.label
        : '${candidate.label} · ${candidate.detail}',
  CategorySuggestion(:final kind) => switch (kind) {
    ContextMentionKind.ref => l10n.composerContextRefHint,
    ContextMentionKind.board => l10n.composerContextBoardHint,
    ContextMentionKind.job => l10n.composerContextJobHint,
  },
  ContextSuggestion(:final candidate) => [
    _contextKindLabel(l10n, candidate.kind),
    candidate.label,
    if (candidate.referenceKind case final kind?)
      referenceKindLabel(l10n, kind),
    if (candidate.elementCount case final count?)
      l10n.composerContextElements(count),
    if (candidate.kind == ContextMentionKind.job && candidate.detail != null)
      candidate.detail!,
    if (candidate.jobStatus case final status?) jobStatusLabel(l10n, status),
  ].join(' · '),
};
