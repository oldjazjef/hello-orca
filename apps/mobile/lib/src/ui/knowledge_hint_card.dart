import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// The "Related knowledge" card the server posts under a request, a plan or a job start. `hints` and `auto` only
/// inform; `ask` offers "Yes, apply", "No" and "Never for this project" while it is pending. Without [actions] (remote
/// work off) the card is read-only. The entries are collapsed until the heading is tapped; an open question stays
/// visible.
class KnowledgeHintCard extends StatefulWidget {
  const KnowledgeHintCard({
    required this.hint,
    this.actions,
    this.onOpenEntry,
    super.key,
  });

  final KnowledgeHint hint;

  /// Answers the card; `null` = read-only.
  final KnowledgeHintActions? actions;

  /// Opens the detail of an entry; without it the entries are not tappable.
  final ValueChanged<KnowledgeHintEntry>? onOpenEntry;

  @override
  State<KnowledgeHintCard> createState() => _KnowledgeHintCardState();
}

class _KnowledgeHintCardState extends State<KnowledgeHintCard> {
  /// The card as the server answered; wins over the message until the message itself shows the answered state.
  KnowledgeHint? _answered;
  bool _expanded = false;
  bool _busy = false;
  String? _error;

  KnowledgeHint get _current {
    final answered = _answered;
    final hint = widget.hint;
    return answered != null &&
            answered.id == hint.id &&
            hint.status == KnowledgeHintStatus.pending
        ? answered
        : hint;
  }

  Future<void> _answer(KnowledgeHintChoice choice) async {
    final actions = widget.actions;
    if (actions == null || _busy) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final hint = await actions.answerHint(widget.hint.id, choice);
      if (mounted) {
        setState(() => _answered = hint);
      }
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(
          () => _error =
              exception is ApiHttpException && exception.statusCode == 409
              ? l10n.knowledgeHintAlreadyAnswered
              : l10n.knowledgeHintFailed,
        );
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final hint = _current;
    final pending = hint.canAnswer;
    final answerable = pending && widget.actions != null;
    final accent = pending ? colors.warning.foreground : colors.primary;
    final heading = switch (hint.stage) {
      KnowledgeHintStage.request => l10n.knowledgeHintRequest,
      KnowledgeHintStage.plan => l10n.knowledgeHintPlan,
      KnowledgeHintStage.job => l10n.knowledgeHintJob,
    };
    final lead = switch (hint.mode) {
      KnowledgeHintMode.hints => l10n.knowledgeHintHintsLead,
      KnowledgeHintMode.ask => l10n.knowledgeHintAskLead,
      KnowledgeHintMode.auto => l10n.knowledgeHintAutoLead,
    };
    final outcome = switch (hint.status) {
      KnowledgeHintStatus.applied =>
        hint.answeredBy == null
            ? l10n.knowledgeHintAppliedAnonymous(hint.appliedEntryIds.length)
            : l10n.knowledgeHintApplied(
                hint.answeredBy!,
                hint.appliedEntryIds.length,
              ),
      KnowledgeHintStatus.declined => l10n.knowledgeHintDeclined,
      KnowledgeHintStatus.never => l10n.knowledgeHintNeverDone,
      _ => null,
    };
    return Container(
      key: const Key('knowledge-hint-card'),
      decoration: BoxDecoration(
        color: colors.card,
        borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
        border: Border.all(color: colors.border),
      ),
      clipBehavior: Clip.antiAlias,
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(width: 3, color: accent),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Semantics(
                      button: true,
                      expanded: _expanded,
                      child: InkWell(
                        key: const Key('hint-toggle'),
                        onTap: () => setState(() => _expanded = !_expanded),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 6),
                          child: Row(
                            children: [
                              Icon(
                                Icons.lightbulb_outline,
                                size: 18,
                                color: accent,
                              ),
                              const SizedBox(width: 6),
                              Expanded(
                                child: Text(
                                  heading,
                                  style: textTheme.titleSmall,
                                ),
                              ),
                              Text(
                                '${hint.entries.length}',
                                style: textTheme.bodySmall?.copyWith(
                                  color: colors.mutedForeground,
                                ),
                              ),
                              Icon(
                                _expanded
                                    ? Icons.expand_less
                                    : Icons.expand_more,
                                size: 20,
                                color: colors.mutedForeground,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                    if (_expanded || pending)
                      Text(
                        lead,
                        style: textTheme.bodyMedium?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    if (_expanded)
                      for (final entry in hint.entries)
                        _HintEntry(
                          entry: entry,
                          onTap: widget.onOpenEntry == null
                              ? null
                              : () => widget.onOpenEntry!(entry),
                        ),
                    if (pending) ...[
                      const SizedBox(height: 12),
                      if (answerable)
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            FilledButton(
                              key: const Key('hint-yes'),
                              onPressed: _busy
                                  ? null
                                  : () => _answer(KnowledgeHintChoice.yes),
                              child: Text(l10n.knowledgeHintYes),
                            ),
                            OutlinedButton(
                              key: const Key('hint-no'),
                              onPressed: _busy
                                  ? null
                                  : () => _answer(KnowledgeHintChoice.no),
                              child: Text(l10n.knowledgeHintNo),
                            ),
                            TextButton(
                              key: const Key('hint-never'),
                              onPressed: _busy
                                  ? null
                                  : () => _answer(KnowledgeHintChoice.never),
                              child: Text(l10n.knowledgeHintNever),
                            ),
                          ],
                        )
                      else
                        Text(
                          l10n.knowledgeHintReadOnly,
                          key: const Key('hint-read-only'),
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                    ] else if (outcome != null) ...[
                      const SizedBox(height: 10),
                      Text(
                        outcome,
                        key: const Key('hint-outcome'),
                        style: textTheme.bodyMedium?.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                    if (_error != null) ...[
                      const SizedBox(height: 6),
                      Text(
                        _error!,
                        key: const Key('hint-error'),
                        style: TextStyle(color: colors.destructive),
                      ),
                    ],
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

class _HintEntry extends StatelessWidget {
  const _HintEntry({required this.entry, required this.onTap});

  final KnowledgeHintEntry entry;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return InkWell(
      key: Key('hint-entry-${entry.entryId}'),
      onTap: onTap,
      borderRadius: BorderRadius.circular(6),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Pill(
                        label: knowledgeKindLabel(l10n, entry.kind),
                        tone: Tone.info,
                      ),
                      if (entry.origin.isNotEmpty)
                        Text(
                          l10n.knowledgeHintFrom(entry.origin),
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    entry.title,
                    style: textTheme.titleSmall?.copyWith(
                      color: onTap == null ? null : colors.primary,
                    ),
                  ),
                  if (entry.snippet.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(
                        entry.snippet,
                        style: textTheme.bodySmall?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    ),
                ],
              ),
            ),
            if (onTap != null)
              Padding(
                padding: const EdgeInsets.only(left: 4, top: 2),
                child: Icon(
                  Icons.chevron_right,
                  size: 18,
                  color: colors.mutedForeground,
                ),
              ),
          ],
        ),
      ),
    );
  }
}
