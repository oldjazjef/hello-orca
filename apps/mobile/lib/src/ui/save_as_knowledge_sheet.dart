import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/settings/validators.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Saves a chat message as a knowledge entry; returns the new entry.
typedef SaveAsKnowledge = Future<KnowledgeEntry> Function(
  ChatMessage message,
  KnowledgeKind kind,
  String? title,
);

/// Long-press menu of a message: today one action, "Save as knowledge", which opens a small sheet for kind and title.
Future<void> showMessageMenu(
  BuildContext context, {
  required ChatMessage message,
  required SaveAsKnowledge save,
}) async {
  final l10n = AppLocalizations.of(context);
  final chosen = await showModalBottomSheet<bool>(
    context: context,
    builder: (sheetContext) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ListTile(
            key: const Key('message-save-knowledge'),
            leading: const Icon(Icons.lightbulb_outline),
            title: Text(l10n.knowledgeSaveAs),
            onTap: () => Navigator.of(sheetContext).pop(true),
          ),
        ],
      ),
    ),
  );
  if ((chosen ?? false) && context.mounted) {
    await showSaveAsKnowledgeSheet(context, message: message, save: save);
  }
}

/// The small sheet: kind and optional title; saves through [save] and says whether the entry waits for a review.
Future<void> showSaveAsKnowledgeSheet(
  BuildContext context, {
  required ChatMessage message,
  required SaveAsKnowledge save,
}) => showSaveTextAsKnowledgeSheet(
  context,
  preview: message.body,
  save: (kind, title) => save(message, kind, title),
);

/// The same sheet for any text (a note of a board): shows [preview], asks for kind and title and saves through [save].
Future<KnowledgeEntry?> showSaveTextAsKnowledgeSheet(
  BuildContext context, {
  required String preview,
  required Future<KnowledgeEntry> Function(KnowledgeKind kind, String? title)
  save,
}) async {
  final messenger = ScaffoldMessenger.of(context);
  final l10n = AppLocalizations.of(context);
  final saved = await showModalBottomSheet<KnowledgeEntry>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => _SaveSheet(preview: preview, save: save),
  );
  if (saved != null) {
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(
            saved.uncertain
                ? l10n.knowledgeSavedProposed
                : l10n.knowledgeSavedApproved,
          ),
        ),
      );
  }
  return saved;
}

class _SaveSheet extends StatefulWidget {
  const _SaveSheet({required this.preview, required this.save});

  final String preview;
  final Future<KnowledgeEntry> Function(KnowledgeKind kind, String? title) save;

  @override
  State<_SaveSheet> createState() => _SaveSheetState();
}

class _SaveSheetState extends State<_SaveSheet> {
  final TextEditingController _title = TextEditingController();
  KnowledgeKind _kind = KnowledgeKind.fact;
  FieldProblem? _problem;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final problem = checkOptionalKnowledgeTitle(_title.text);
    if (problem != null) {
      setState(() => _problem = problem);
      return;
    }
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final entry = await widget.save(_kind, _title.text);
      if (mounted) {
        Navigator.of(context).pop(entry);
      }
    } on Object catch (error) {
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
    final preview = widget.preview.trim();
    return Padding(
      padding: EdgeInsets.fromLTRB(
        16,
        0,
        16,
        16 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              l10n.knowledgeSaveAs,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: colors.neutral.background,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                preview,
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: colors.mutedForeground),
              ),
            ),
            const SizedBox(height: 14),
            Text(
              l10n.knowledgeSaveKind,
              style: Theme.of(context).textTheme.labelLarge,
            ),
            const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final kind in KnowledgeKind.values)
                  ChoiceChip(
                    key: Key('knowledge-save-kind-${kind.wire}'),
                    label: Text(knowledgeKindLabel(l10n, kind)),
                    selected: _kind == kind,
                    onSelected: _busy
                        ? null
                        : (_) => setState(() => _kind = kind),
                  ),
              ],
            ),
            const SizedBox(height: 14),
            TextField(
              key: const Key('knowledge-save-title'),
              controller: _title,
              enabled: !_busy,
              maxLength: knowledgeTitleMax,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(
                labelText: l10n.knowledgeSaveTitle,
                hintText: l10n.knowledgeSaveTitleHint,
                errorText: problemOrNull(l10n, _problem),
              ),
              onChanged: (_) {
                if (_problem != null) {
                  setState(() => _problem = null);
                }
              },
            ),
            Text(
              l10n.knowledgeSaveHelp,
              style: TextStyle(color: colors.mutedForeground, fontSize: 12),
            ),
            if (_error case final error?) ...[
              const SizedBox(height: 8),
              Text(error, style: TextStyle(color: colors.danger.foreground)),
            ],
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                key: const Key('knowledge-save'),
                onPressed: _busy ? null : () => unawaited(_save()),
                child: _busy
                    ? const SizedBox.square(
                        dimension: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(l10n.knowledgeSave),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
