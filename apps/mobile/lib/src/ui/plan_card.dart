import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Der Plan des Koordinators direkt im Chat (FR-KOOR-03, FR-MOB-08): Zusammenfassung, Teilaufgaben mit Stand und
/// – wenn der Server es erlaubt – «Ablehnen» und «Freigeben». Anpassen bleibt der Webapp vorbehalten.
class PlanCard extends StatefulWidget {
  const PlanCard({
    required this.planId,
    required this.actions,
    this.revision = 0,
    super.key,
  });

  final String planId;
  final PlanActions actions;

  /// Ändert sich, wenn der Plan neu geladen werden soll (z. B. nach einem Live-Ereignis).
  final int revision;

  @override
  State<PlanCard> createState() => _PlanCardState();
}

class _PlanCardState extends State<PlanCard> {
  Plan? _plan;
  String? _loadError;
  String? _actionError;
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
        setState(() => _loadError = exception.message);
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
        setState(() => _actionError = exception.message);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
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
            : Text(_loadError!, style: TextStyle(color: colors.destructive)),
      );
    }
    final muted = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    final canDecide = plan.canApprove && plan.status == PlanStatus.proposed;
    return OrcaCard(
      key: const Key('plan-card'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('Plan', style: textTheme.titleSmall),
              const SizedBox(width: 8),
              Pill(
                label: planStatusLabel(plan.status),
                tone: planStatusTone(plan.status),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(plan.summary),
          const SizedBox(height: 4),
          Text(
            'Angefragt von ${plan.requestedByName ?? 'einem Mitglied'}'
            '${plan.approvedByName == null ? '' : ' · freigegeben von ${plan.approvedByName}'}',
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
                                'nach ${task.dependsOn.join(', ')}',
                              if (task.repositories.isNotEmpty)
                                'Repositories: ${task.repositories.join(', ')}',
                            ].join(' · '),
                            style: muted,
                          ),
                        Text(planTaskStatus(task), style: muted),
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
                  child: const Text('Ablehnen'),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  key: const Key('approve-plan'),
                  onPressed: _busy ? null : () => _decide(approve: true),
                  child: const Text('Freigeben'),
                ),
              ],
            ),
          ],
          if (_actionError != null) ...[
            const SizedBox(height: 8),
            Text(_actionError!, style: TextStyle(color: colors.destructive)),
          ],
        ],
      ),
    );
  }
}
