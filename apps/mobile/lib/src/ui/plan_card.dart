import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// The coordinator's plan right in the chat (FR-KOOR-03, FR-MOB-08): summary, subtasks with their state and, if the
/// server allows it, “Reject” and “Approve”. Editing stays with the web app.
class PlanCard extends StatefulWidget {
  const PlanCard({
    required this.planId,
    required this.actions,
    this.revision = 0,
    this.readOnly = false,
    super.key,
  });

  /// Remote work is off for the project: the card shows the plan without “Reject” and “Approve”.
  final bool readOnly;

  final String planId;
  final PlanActions actions;

  /// Changes when the plan should be reloaded (e.g. after a live event).
  final int revision;

  @override
  State<PlanCard> createState() => _PlanCardState();
}

class _PlanCardState extends State<PlanCard> {
  Plan? _plan;
  OrcaException? _loadError;
  OrcaException? _actionError;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(PlanCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.revision != widget.revision ||
        oldWidget.planId != widget.planId) {
      unawaited(_load());
    }
  }

  Future<void> _load() async {
    try {
      final plan = await widget.actions.loadPlan(widget.planId);
      if (mounted) {
        setState(() {
          _plan = plan;
          _loadError = null;
        });
      }
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _loadError = exception);
      }
    }
  }

  Future<void> _decide({required bool approve}) async {
    setState(() {
      _busy = true;
      _actionError = null;
    });
    try {
      final plan = approve
          ? await widget.actions.approvePlan(widget.planId)
          : await widget.actions.rejectPlan(widget.planId);
      if (mounted) {
        setState(() => _plan = plan);
      }
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _actionError = exception);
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
    final plan = _plan;
    if (plan == null) {
      return OrcaCard(
        child: _loadError == null
            ? const Center(
                child: SizedBox(
                  width: 20,
                  height: 20,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              )
            : Text(
                localizedErrorText(l10n, _loadError!),
                style: TextStyle(color: colors.destructive),
              ),
      );
    }
    final muted = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    final canDecide =
        !widget.readOnly &&
        plan.canApprove &&
        plan.status == PlanStatus.proposed;
    return OrcaCard(
      key: const Key('plan-card'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(l10n.planTitle, style: textTheme.titleSmall),
              const SizedBox(width: 8),
              Pill(
                label: planStatusLabel(l10n, plan.status),
                tone: planStatusTone(plan.status),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(plan.summary),
          const SizedBox(height: 4),
          Text(_requestedText(l10n, plan), style: muted),
          if (plan.startAfter.isNotEmpty)
            Text(
              l10n.planStartsAfter(
                plan.startAfter.map((number) => '#$number').join(', '),
              ),
              key: const Key('plan-start-after'),
              style: muted,
            ),
          const SizedBox(height: 12),
          for (final (index, task) in plan.tasks.indexed)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 22,
                    height: 22,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: colors.muted,
                      shape: BoxShape.circle,
                    ),
                    child: Text(
                      '${index + 1}',
                      style: textTheme.labelSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        MentionText('@${task.target} ${task.instruction}'),
                        if (task.dependsOn.isNotEmpty ||
                            task.repositories.isNotEmpty)
                          Text(
                            [
                              if (task.dependsOn.isNotEmpty)
                                l10n.planAfter(task.dependsOn.join(', ')),
                              if (task.repositories.isNotEmpty)
                                l10n.planRepositories(
                                  task.repositories.join(', '),
                                ),
                            ].join(' · '),
                            style: muted,
                          ),
                        Text(planTaskStatus(l10n, task), style: muted),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          if (canDecide) ...[
            Divider(color: colors.border, height: 20),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                OutlinedButton(
                  key: const Key('reject-plan'),
                  onPressed: _busy ? null : () => _decide(approve: false),
                  child: Text(l10n.reject),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  key: const Key('approve-plan'),
                  onPressed: _busy ? null : () => _decide(approve: true),
                  child: Text(l10n.approve),
                ),
              ],
            ),
          ],
          if (_actionError != null) ...[
            const SizedBox(height: 8),
            Text(
              localizedErrorText(l10n, _actionError!),
              style: TextStyle(color: colors.destructive),
            ),
          ],
        ],
      ),
    );
  }
}

String _requestedText(AppLocalizations l10n, Plan plan) {
  final requested = plan.requestedByName == null
      ? l10n.planRequestedByMember
      : l10n.planRequestedBy(plan.requestedByName!);
  final approver = plan.approvedByName;
  return approver == null
      ? requested
      : l10n.planRequestedByApprovedBy(requested, approver);
}
