import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/settings/validators.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

String knowledgeKindLabel(AppLocalizations l10n, KnowledgeKind kind) =>
    switch (kind) {
      KnowledgeKind.requirement => l10n.knowledgeKindRequirement,
      KnowledgeKind.decision => l10n.knowledgeKindDecision,
      KnowledgeKind.rule => l10n.knowledgeKindRule,
      KnowledgeKind.fact => l10n.knowledgeKindFact,
      KnowledgeKind.content => l10n.knowledgeKindContent,
      KnowledgeKind.concept => l10n.knowledgeKindConcept,
    };

String knowledgeStatusLabel(AppLocalizations l10n, KnowledgeStatus status) =>
    switch (status) {
      KnowledgeStatus.proposed => l10n.knowledgeStatusProposed,
      KnowledgeStatus.approved => l10n.knowledgeStatusApproved,
      KnowledgeStatus.rejected => l10n.knowledgeStatusRejected,
      KnowledgeStatus.outdated => l10n.knowledgeStatusOutdated,
      KnowledgeStatus.superseded => l10n.knowledgeStatusSuperseded,
    };

Tone knowledgeStatusTone(KnowledgeStatus status) => switch (status) {
  KnowledgeStatus.proposed => Tone.warning,
  KnowledgeStatus.approved => Tone.success,
  KnowledgeStatus.rejected => Tone.danger,
  KnowledgeStatus.outdated || KnowledgeStatus.superseded => Tone.neutral,
};

String knowledgeEdgeLabel(AppLocalizations l10n, KnowledgeEdgeKind kind) =>
    switch (kind) {
      KnowledgeEdgeKind.justifies => l10n.knowledgeEdgeJustifies,
      KnowledgeEdgeKind.implements => l10n.knowledgeEdgeImplements,
      KnowledgeEdgeKind.supersedes => l10n.knowledgeEdgeSupersedes,
      KnowledgeEdgeKind.contradicts => l10n.knowledgeEdgeContradicts,
      KnowledgeEdgeKind.dependsOn => l10n.knowledgeEdgeDependsOn,
      KnowledgeEdgeKind.concerns => l10n.knowledgeEdgeConcerns,
      KnowledgeEdgeKind.similarTo => l10n.knowledgeEdgeSimilarTo,
    };

String knowledgeActionLabel(AppLocalizations l10n, KnowledgeAction action) =>
    switch (action) {
      KnowledgeAction.created => l10n.knowledgeActionCreated,
      KnowledgeAction.edited => l10n.knowledgeActionEdited,
      KnowledgeAction.approved => l10n.knowledgeActionApproved,
      KnowledgeAction.rejected => l10n.knowledgeActionRejected,
      KnowledgeAction.merged => l10n.knowledgeActionMerged,
      KnowledgeAction.promoted => l10n.knowledgeActionPromoted,
      KnowledgeAction.statusChanged => l10n.knowledgeActionStatusChanged,
      KnowledgeAction.flagged => l10n.knowledgeActionFlagged,
    };

String knowledgeSourceLabel(AppLocalizations l10n, KnowledgeSourceKind kind) =>
    switch (kind) {
      KnowledgeSourceKind.manual => l10n.knowledgeSourceManual,
      KnowledgeSourceKind.chatMessage => l10n.knowledgeSourceChatMessage,
      KnowledgeSourceKind.plan => l10n.knowledgeSourcePlan,
      KnowledgeSourceKind.reference => l10n.knowledgeSourceReference,
      KnowledgeSourceKind.repoFile => l10n.knowledgeSourceRepoFile,
      KnowledgeSourceKind.job => l10n.knowledgeSourceJob,
      KnowledgeSourceKind.feedback => l10n.knowledgeSourceFeedback,
      KnowledgeSourceKind.humanAnswer => l10n.knowledgeSourceHumanAnswer,
      KnowledgeSourceKind.pullRequest => l10n.knowledgeSourcePullRequest,
      KnowledgeSourceKind.test => l10n.knowledgeSourceTest,
      KnowledgeSourceKind.document => l10n.knowledgeSourceDocument,
      KnowledgeSourceKind.board => l10n.knowledgeSourceBoard,
    };

/// Kind, status and, for proposed entries, the mark that the entry is not reviewed yet.
class KnowledgeBadges extends StatelessWidget {
  const KnowledgeBadges({required this.entry, super.key});

  final KnowledgeEntry entry;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Wrap(
      spacing: 6,
      runSpacing: 6,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Pill(label: knowledgeKindLabel(l10n, entry.kind), tone: Tone.info),
        if (entry.uncertain)
          Pill(
            key: const Key('knowledge-uncertain'),
            label: l10n.knowledgeUncertain,
            tone: Tone.warning,
            leading: const Icon(Icons.help_outline, size: 12),
          )
        else
          Pill(
            label: knowledgeStatusLabel(l10n, entry.status),
            tone: knowledgeStatusTone(entry.status),
          ),
        if (entry.flagged)
          Pill(
            key: const Key('knowledge-flagged'),
            label: l10n.knowledgeFlagged,
            tone: Tone.warning,
            leading: const Icon(Icons.flag_outlined, size: 12),
          ),
      ],
    );
  }
}

/// Why knowledge maintenance flagged an entry (and when), under the badges of a list card or at the top of the detail.
class KnowledgeFlagNote extends StatelessWidget {
  const KnowledgeFlagNote({
    required this.entry,
    this.compact = false,
    super.key,
  });

  final KnowledgeEntry entry;

  /// In a list: the reason only, at most two lines.
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final tone = OrcaColors.of(context).tone(Tone.warning);
    final reason = entry.flaggedReason;
    if (compact) {
      if (reason == null) {
        return const SizedBox.shrink();
      }
      return Row(
        key: Key('knowledge-flag-reason-${entry.id}'),
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.flag_outlined, size: 14, color: tone.foreground),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              reason,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, color: tone.foreground),
            ),
          ),
        ],
      );
    }
    final at = entry.flaggedAt;
    return Container(
      key: const Key('knowledge-flag-note'),
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tone.background,
        borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.flag, size: 16, color: tone.foreground),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  at == null
                      ? l10n.knowledgeFlagged
                      : '${l10n.knowledgeFlagged} · ${l10n.knowledgeFlaggedOn(dateLabel(at, l10n.localeName))}',
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    color: tone.foreground,
                  ),
                ),
              ),
            ],
          ),
          if (reason != null) ...[
            const SizedBox(height: 6),
            Text(reason, style: TextStyle(color: tone.foreground)),
          ],
          const SizedBox(height: 6),
          Text(
            l10n.knowledgeFlaggedHint,
            style: TextStyle(
              fontSize: 12,
              color: tone.foreground.withValues(alpha: 0.8),
            ),
          ),
        ],
      ),
    );
  }
}

/// Text for a failed review action; 403 means the person may not review.
String knowledgeActionError(AppLocalizations l10n, Object error) {
  if (error is ApiHttpException && error.statusCode == 403) {
    return l10n.knowledgeForbidden;
  }
  if (error is OrcaException) {
    return localizedErrorText(l10n, error);
  }
  return l10n.knowledgeActionFailed;
}

void _toast(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
}

/// Approves the entries with [ids]; shows the result. `true` if the server accepted the request.
Future<bool> approveKnowledgeEntries(
  BuildContext context,
  KnowledgeRepository repository,
  List<String> ids,
) async {
  final l10n = AppLocalizations.of(context);
  final messenger = ScaffoldMessenger.of(context);
  void say(String text) => messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
  try {
    if (ids.length == 1) {
      await repository.approve(ids.single);
      say(l10n.knowledgeApproved);
    } else {
      var approved = 0;
      var skipped = 0;
      for (var start = 0; start < ids.length; start += knowledgeBulkMax) {
        final end = start + knowledgeBulkMax;
        final result = await repository.bulkApprove(
          ids.sublist(start, end > ids.length ? ids.length : end),
        );
        approved += result.approved;
        skipped += result.skipped;
      }
      say(l10n.knowledgeBulkApproved(approved, skipped));
    }
    return true;
  } on Object catch (error) {
    say(knowledgeActionError(l10n, error));
    return false;
  }
}

/// Asks for a reason and rejects the entry. `true` if it was rejected.
Future<bool> rejectKnowledgeEntry(
  BuildContext context,
  KnowledgeRepository repository,
  KnowledgeEntry entry,
) async {
  final l10n = AppLocalizations.of(context);
  final reason = await showDialog<String>(
    context: context,
    builder: (_) => _RejectDialog(title: entry.title),
  );
  if (reason == null || !context.mounted) {
    return false;
  }
  try {
    await repository.reject(entry.id, reason);
    if (context.mounted) {
      _toast(context, l10n.knowledgeRejected);
    }
    return true;
  } on Object catch (error) {
    if (context.mounted) {
      _toast(context, knowledgeActionError(l10n, error));
    }
    return false;
  }
}

class _RejectDialog extends StatefulWidget {
  const _RejectDialog({required this.title});

  final String title;

  @override
  State<_RejectDialog> createState() => _RejectDialogState();
}

class _RejectDialogState extends State<_RejectDialog> {
  final TextEditingController _reason = TextEditingController();
  FieldProblem? _problem;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  void _submit() {
    final problem = checkKnowledgeReason(_reason.text);
    if (problem != null) {
      setState(() => _problem = problem);
      return;
    }
    Navigator.of(context).pop(_reason.text.trim());
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return AlertDialog(
      title: Text(l10n.knowledgeRejectTitle),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            widget.title,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: colors.mutedForeground),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('knowledge-reject-reason'),
            controller: _reason,
            autofocus: true,
            minLines: 2,
            maxLines: 4,
            maxLength: knowledgeReasonMax,
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(
              labelText: l10n.knowledgeRejectReason,
              hintText: l10n.knowledgeRejectReasonHint,
              errorText: problemOrNull(l10n, _problem),
            ),
            onChanged: (_) {
              if (_problem != null) {
                setState(() => _problem = null);
              }
            },
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.cancel),
        ),
        TextButton(
          key: const Key('knowledge-reject-confirm'),
          onPressed: _submit,
          style: TextButton.styleFrom(
            foregroundColor: colors.danger.foreground,
          ),
          child: Text(l10n.knowledgeReject),
        ),
      ],
    );
  }
}

/// Says that the knowledge of a past day is shown; [onReset] goes back to today.
class KnowledgeAsOfBanner extends StatelessWidget {
  const KnowledgeAsOfBanner({required this.day, this.onReset, super.key});

  /// `2026-03-01`.
  final String day;
  final VoidCallback? onReset;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final tone = OrcaColors.of(context).tone(Tone.warning);
    final date = DateTime.tryParse(day);
    return Container(
      key: const Key('knowledge-asof-banner'),
      width: double.infinity,
      color: tone.background,
      padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
      child: Row(
        children: [
          Icon(Icons.history, size: 20, color: tone.foreground),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  l10n.knowledgeAsOfBanner(
                    date == null ? day : dateLabel(date, l10n.localeName),
                  ),
                  style: TextStyle(
                    color: tone.foreground,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                Text(
                  l10n.knowledgeAsOfHint,
                  style: TextStyle(color: tone.foreground, fontSize: 12),
                ),
              ],
            ),
          ),
          if (onReset != null)
            TextButton(
              key: const Key('knowledge-asof-reset'),
              onPressed: onReset,
              child: Text(l10n.knowledgeAsOfReset),
            ),
        ],
      ),
    );
  }
}
