import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/mentions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/references_view.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Loads what `@` can point to in a project (`GET .../context-mention-candidates`).
typedef ContextCandidatesLoader =
    Future<List<ContextMentionCandidate>> Function();

const double _listMaxHeight = 220;

/// Text field of a prompt (team, agent, coordinator) with `@` suggestions for the project's references, boards and
/// files, shown below the field. Without [loadCandidates] (a workspace template belongs to no project) it is an
/// ordinary text field. Jobs are not suggested, since prompts outlive them; `@job:12` can still be typed.
class MentionTextField extends StatefulWidget {
  const MentionTextField({
    required this.controller,
    required this.decoration,
    this.loadCandidates,
    this.fieldKey,
    this.enabled,
    this.minLines = 1,
    this.maxLines = 1,
    this.autocorrect = true,
    this.onChanged,
    super.key,
  });

  final TextEditingController controller;
  final InputDecoration decoration;
  final ContextCandidatesLoader? loadCandidates;
  final Key? fieldKey;
  final bool? enabled;
  final int minLines;
  final int maxLines;
  final bool autocorrect;
  final ValueChanged<String>? onChanged;

  @override
  State<MentionTextField> createState() => _MentionTextFieldState();
}

class _MentionTextFieldState extends State<MentionTextField> {
  final FocusNode _focus = FocusNode();
  List<ContextMentionCandidate> _candidates = const [];

  @override
  void initState() {
    super.initState();
    _focus.addListener(_onFocusChange);
    widget.controller.addListener(_refresh);
  }

  @override
  void didUpdateWidget(MentionTextField oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_refresh);
      widget.controller.addListener(_refresh);
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(_refresh);
    _focus
      ..removeListener(_onFocusChange)
      ..dispose();
    super.dispose();
  }

  /// The cursor moved or the text changed: the open term may be another one.
  void _refresh() {
    if (_focus.hasFocus) {
      setState(() {});
    }
  }

  void _onFocusChange() {
    if (_focus.hasFocus) {
      unawaited(_load());
    }
    setState(() {});
  }

  Future<void> _load() async {
    final load = widget.loadCandidates;
    if (load == null) {
      return;
    }
    try {
      final loaded = await load();
      if (mounted) {
        setState(
          () => _candidates = [
            for (final candidate in loaded)
              if (candidate.kind != ContextMentionKind.job) candidate,
          ],
        );
      }
    } on OrcaException {
      // Without suggestions a mention can still be typed by hand.
    }
  }

  MentionQuery? get _query {
    final selection = widget.controller.selection;
    return _focus.hasFocus && selection.isValid && selection.isCollapsed
        ? activeMentionQuery(widget.controller.text, selection.baseOffset)
        : null;
  }

  void _pick(MentionQuery query, MentionSuggestion suggestion) {
    final result = applyMentionSuggestion(
      widget.controller.text,
      query,
      suggestion,
    );
    widget.controller.value = TextEditingValue(
      text: result.text,
      selection: TextSelection.collapsed(offset: result.cursor),
    );
    widget.onChanged?.call(result.text);
  }

  @override
  Widget build(BuildContext context) {
    final query = _query;
    final suggestions = query == null
        ? const <MentionSuggestion>[]
        : mentionSuggestions(query, const [], _candidates);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          key: widget.fieldKey,
          controller: widget.controller,
          focusNode: _focus,
          enabled: widget.enabled,
          minLines: widget.minLines,
          maxLines: widget.maxLines,
          autocorrect: widget.autocorrect,
          // Keeps room for the list between the cursor and the keyboard.
          scrollPadding: widget.loadCandidates == null
              ? const EdgeInsets.all(20)
              : const EdgeInsets.fromLTRB(20, 20, 20, _listMaxHeight + 20),
          decoration: widget.decoration,
          onChanged: widget.onChanged,
        ),
        if (suggestions.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            // Taps on the list do not count as "outside": the field keeps the focus.
            child: TextFieldTapRegion(
              child: MentionSuggestionList(
                suggestions: suggestions,
                onPick: (suggestion) => _pick(query!, suggestion),
              ),
            ),
          ),
      ],
    );
  }
}

/// The suggestions for an open `@…`: people, teams, agents, the categories (`@ref:` …) and their items.
class MentionSuggestionList extends StatelessWidget {
  const MentionSuggestionList({
    required this.suggestions,
    required this.onPick,
    super.key,
  });

  final List<MentionSuggestion> suggestions;
  final ValueChanged<MentionSuggestion> onPick;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Container(
      constraints: const BoxConstraints(maxHeight: _listMaxHeight),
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
                onTap: () => onPick(suggestion),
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
  ContextMentionKind.file => Icons.insert_drive_file_outlined,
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
      ContextMentionKind.file => l10n.composerContextFile,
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
    ContextMentionKind.file => l10n.composerContextFileHint,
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
