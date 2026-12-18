import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// How many steps the card shows before "Show all".
const int visibleWorkSteps = 5;

/// The plan of a work that waits for approval (the work's own or that of a coordinator step); `null` without one.
String? proposedPlanId(Job work, List<Job> steps) => [work, ...steps]
    .map((job) => job.plan)
    .whereType<JobPlanRef>()
    .where((plan) => plan.status == PlanStatus.proposed)
    .firstOrNull
    ?.id;

/// A step waits for you: it asks a question or its change set needs your decision.
bool stepNeedsYou(Job step) =>
    step.pendingDecision != null || step.status == JobStatus.waitingForInput;

/// State of a work while its steps are still going on (like `workState` in the web app): "Waiting on you" if a step
/// needs an approval or an answer, "Running" if a step is working. `null` when the work's own state says it all.
({String label, Tone tone})? workState(
  AppLocalizations l10n,
  Job work,
  List<Job> steps,
) {
  if (steps.any(stepNeedsYou) || proposedPlanId(work, steps) != null) {
    return (label: l10n.workWaitingOnYou, tone: Tone.purple);
  }
  if (!work.status.isActive &&
      steps.any((step) => step.status.isActive && step.closedAt == null)) {
    return (label: l10n.workRunning, tone: Tone.warning);
  }
  return null;
}

/// Steps of a work on its card in the main chat: every sub-task (coordinator task, plan step, follow-up task, check)
/// as one line with its state, and the plan that waits for approval. A tap on a step opens it.
class WorkSteps extends StatefulWidget {
  const WorkSteps({
    required this.work,
    required this.steps,
    this.onOpen,
    this.planBuilder,
    super.key,
  });

  final Job work;
  final List<Job> steps;

  /// Opens the step with this job id.
  final void Function(String jobId)? onOpen;

  /// Builds the card of a proposed plan; without it the plan is not shown.
  final Widget Function(String planId)? planBuilder;

  @override
  State<WorkSteps> createState() => _WorkStepsState();
}

class _WorkStepsState extends State<WorkSteps> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final steps = widget.steps;
    final planId = proposedPlanId(widget.work, steps);
    final hidden = _expanded
        ? 0
        : (steps.length - visibleWorkSteps).clamp(0, steps.length);
    final visible = steps.sublist(hidden);
    final state = workState(l10n, widget.work, steps);
    return Column(
      key: const Key('work-steps'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (planId != null && widget.planBuilder != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: widget.planBuilder!(planId),
          ),
        if (steps.isNotEmpty) ...[
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: Text(
                  l10n.workSteps(steps.length),
                  style: TextStyle(
                    color: colors.mutedForeground,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              if (state != null) Pill(label: state.label, tone: state.tone),
            ],
          ),
          const SizedBox(height: 4),
          if (hidden > 0)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(
                key: const Key('work-steps-more'),
                onPressed: () => setState(() => _expanded = true),
                child: Text(l10n.workMore(hidden)),
              ),
            ),
          for (final step in visible)
            WorkStepTile(
              step: step,
              onTap: widget.onOpen == null
                  ? null
                  : () => widget.onOpen!(step.id),
            ),
        ],
      ],
    );
  }
}

/// One step: status dot, "#12 title", agent and state; marked when it needs you.
class WorkStepTile extends StatelessWidget {
  const WorkStepTile({required this.step, this.onTap, super.key});

  final Job step;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final status = jobStatusDisplay(l10n, step);
    final needsYou = stepNeedsYou(step);
    final tone = needsYou ? Tone.purple : status.tone;
    final label = step.pendingDecision == PendingDecision.approval
        ? l10n.workApprovalNeeded
        : status.label;
    return InkWell(
      key: const Key('work-step'),
      borderRadius: BorderRadius.circular(8),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 5),
              child: Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(
                  color: colors.tone(tone).foreground,
                  shape: BoxShape.circle,
                ),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '#${step.number} ${jobTitle(step)}',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  Text(
                    '@${step.agentHandle} · $label',
                    style: TextStyle(
                      color: needsYou
                          ? colors.purple.foreground
                          : colors.mutedForeground,
                      fontSize: 12,
                    ),
                  ),
                ],
              ),
            ),
            Icon(Icons.chevron_right, size: 18, color: colors.mutedForeground),
          ],
        ),
      ),
    );
  }
}
