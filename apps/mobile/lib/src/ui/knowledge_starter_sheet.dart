import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// "Start with knowledge from similar projects": suggestions of other bases with checkboxes, best fits first. Pops with
/// the number of entries that were created, or `null` if nothing was added.
Future<int?> showKnowledgeStarterSheet(
  BuildContext context, {
  required KnowledgeRepository repository,
}) => showModalBottomSheet<int>(
  context: context,
  isScrollControlled: true,
  showDragHandle: true,
  useSafeArea: true,
  builder: (_) => KnowledgeStarterSheet(repository: repository),
);

class KnowledgeStarterSheet extends StatefulWidget {
  const KnowledgeStarterSheet({required this.repository, super.key});

  final KnowledgeRepository repository;

  @override
  State<KnowledgeStarterSheet> createState() => _KnowledgeStarterSheetState();
}

class _KnowledgeStarterSheetState extends State<KnowledgeStarterSheet> {
  late Future<List<KnowledgeStarterSuggestion>> _suggestions = widget.repository
      .starterSuggestions();
  final Set<String> _selected = <String>{};
  bool _busy = false;
  String? _error;

  void _reload() => setState(() {
    _suggestions = widget.repository.starterSuggestions();
  });

  Future<void> _add() async {
    if (_busy || _selected.isEmpty) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    final navigator = Navigator.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.repository.applyStarter(_selected.toList());
      if (mounted) {
        navigator.pop(result.created);
      }
    } on OrcaException catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = knowledgeActionError(l10n, error);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.9,
      minChildSize: 0.5,
      maxChildSize: 0.95,
      builder: (context, scroll) => FutureBuilder<List<KnowledgeStarterSuggestion>>(
        future: _suggestions,
        builder: (context, snapshot) {
          final error = snapshot.error;
          if (error != null) {
            return ErrorRetry(
              message: error is OrcaException
                  ? localizedErrorText(l10n, error)
                  : l10n.knowledgeStarterLoadFailed,
              onRetry: _reload,
            );
          }
          final suggestions = snapshot.data;
          if (suggestions == null) {
            return const Center(child: CircularProgressIndicator());
          }
          final allSelected =
              suggestions.isNotEmpty &&
              _selected.length ==
                  suggestions.length.clamp(0, knowledgeStarterMax);
          return Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      l10n.knowledgeStarterButton,
                      style: textTheme.titleMedium,
                    ),
                    const SizedBox(height: 4),
                    Text(
                      l10n.knowledgeStarterHint,
                      style: textTheme.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: suggestions.isEmpty
                    ? ListView(
                        controller: scroll,
                        padding: const EdgeInsets.all(32),
                        children: [
                          Text(
                            l10n.knowledgeStarterEmpty,
                            key: const Key('starter-empty'),
                            textAlign: TextAlign.center,
                            style: TextStyle(color: colors.mutedForeground),
                          ),
                        ],
                      )
                    : ListView(
                        key: const Key('starter-list'),
                        controller: scroll,
                        padding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
                        children: [
                          CheckboxListTile(
                            key: const Key('starter-select-all'),
                            contentPadding: const EdgeInsets.symmetric(
                              horizontal: 4,
                            ),
                            controlAffinity: ListTileControlAffinity.leading,
                            title: Text(l10n.knowledgeStarterSelectAll),
                            value: allSelected,
                            onChanged: _busy
                                ? null
                                : (on) => setState(() {
                                    _selected.clear();
                                    if (on ?? false) {
                                      _selected.addAll(
                                        suggestions
                                            .take(knowledgeStarterMax)
                                            .map((s) => s.entryId),
                                      );
                                    }
                                  }),
                          ),
                          for (final suggestion in suggestions)
                            _SuggestionTile(
                              suggestion: suggestion,
                              selected: _selected.contains(suggestion.entryId),
                              enabled:
                                  !_busy &&
                                  (_selected.contains(suggestion.entryId) ||
                                      _selected.length < knowledgeStarterMax),
                              onChanged: (on) => setState(() {
                                if (on) {
                                  _selected.add(suggestion.entryId);
                                } else {
                                  _selected.remove(suggestion.entryId);
                                }
                              }),
                            ),
                        ],
                      ),
              ),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
                  child: Text(
                    _error!,
                    style: TextStyle(color: colors.destructive),
                  ),
                ),
              Material(
                elevation: 4,
                child: SafeArea(
                  top: false,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 16,
                      vertical: 8,
                    ),
                    child: Row(
                      children: [
                        TextButton(
                          onPressed: _busy
                              ? null
                              : () => Navigator.of(context).pop(),
                          child: Text(l10n.cancel),
                        ),
                        const Spacer(),
                        FilledButton.icon(
                          key: const Key('starter-add'),
                          onPressed: _busy || _selected.isEmpty
                              ? null
                              : () => unawaited(_add()),
                          icon: const Icon(Icons.library_add_outlined),
                          label: Text(
                            _selected.isEmpty
                                ? l10n.knowledgeStarterAdd
                                : '${l10n.knowledgeStarterAdd} (${_selected.length})',
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _SuggestionTile extends StatelessWidget {
  const _SuggestionTile({
    required this.suggestion,
    required this.selected,
    required this.enabled,
    required this.onChanged,
  });

  final KnowledgeStarterSuggestion suggestion;
  final bool selected;
  final bool enabled;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final body = suggestion.body.trim();
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: OrcaCard(
        onTap: enabled ? () => onChanged(!selected) : null,
        padding: const EdgeInsets.fromLTRB(4, 8, 12, 10),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Checkbox(
              key: Key('starter-select-${suggestion.entryId}'),
              value: selected,
              onChanged: enabled ? (on) => onChanged(on ?? false) : null,
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Pill(
                          label: knowledgeKindLabel(l10n, suggestion.kind),
                          tone: Tone.info,
                        ),
                        Text(
                          l10n.knowledgeStarterFrom(suggestion.origin),
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(suggestion.title, style: textTheme.titleSmall),
                    if (body.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Text(
                          body,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
