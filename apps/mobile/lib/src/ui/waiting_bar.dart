import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Kind of a task that waits for the person.
enum WaitingKind { approval, conflict, login, question, plan }

/// A task that waits for the person, offered right above the main chat's composer (like `waiting-bar.ts` of the
/// web app).
@immutable
class WaitingItem {
  const WaitingItem(this.job, this.kind);

  final Job job;
  final WaitingKind kind;
}

/// What waits for the person: change sets to approve, conflicts, sign-ins, questions and plans. Only the newest
/// attempt of each job counts; closed jobs never do. Newest first.
List<WaitingItem> waitingItems(Iterable<Job> jobs) {
  final newest = <int, Job>{};
  for (final job in jobs) {
    final known = newest[job.number];
    if (known == null || job.attempt > known.attempt) {
      newest[job.number] = job;
    }
  }
  final sorted = newest.values.toList()
    ..sort((a, b) => b.number.compareTo(a.number));
  return [
    for (final job in sorted)
      if (job.closedAt == null)
        if (job.pendingDecision == PendingDecision.approval)
          WaitingItem(job, WaitingKind.approval)
        else if (job.pendingDecision == PendingDecision.conflict)
          WaitingItem(job, WaitingKind.conflict)
        else if (job.waitingForLogin != null)
          WaitingItem(job, WaitingKind.login)
        else if (job.status == JobStatus.waitingForInput)
          WaitingItem(job, WaitingKind.question)
        else if (job.plan?.status == PlanStatus.proposed)
          WaitingItem(job, WaitingKind.plan),
  ];
}

/// "Waiting on you" above the composer: approve or open waiting tasks without scrolling through the chat.
class WaitingBar extends StatefulWidget {
  const WaitingBar({
    required this.jobs,
    required this.onOpen,
    this.onApprove,
    super.key,
  });

  final List<Job> jobs;
  final void Function(String jobId) onOpen;

  /// Approve and merge a change set; `null` in a read-only project (only "Open").
  final void Function(Job job)? onApprove;

  @override
  State<WaitingBar> createState() => _WaitingBarState();
}

class _WaitingBarState extends State<WaitingBar> {
  static const int _visible = 2;
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final items = waitingItems(widget.jobs);
    if (items.isEmpty) {
      return const SizedBox.shrink();
    }
    final shown = _expanded ? items : items.take(_visible).toList();
    return Container(
      key: const Key('waiting-bar'),
      width: double.infinity,
      constraints: BoxConstraints(
        maxHeight: MediaQuery.sizeOf(context).height * 0.4,
      ),
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final item in shown)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: _WaitingRow(
                  item: item,
                  onOpen: () => widget.onOpen(item.job.id),
                  onApprove:
                      item.kind == WaitingKind.approval &&
                          widget.onApprove != null
                      ? () => widget.onApprove!(item.job)
                      : null,
                ),
              ),
            if (items.length > _visible)
              TextButton(
                key: const Key('waiting-more'),
                onPressed: () => setState(() => _expanded = !_expanded),
                style: TextButton.styleFrom(
                  padding: EdgeInsets.zero,
                  minimumSize: const Size(0, 32),
                  foregroundColor: colors.primary,
                ),
                child: Text(
                  _expanded
                      ? l10n.waitingLess
                      : l10n.waitingMore(items.length - _visible),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _WaitingRow extends StatelessWidget {
  const _WaitingRow({required this.item, required this.onOpen, this.onApprove});

  final WaitingItem item;
  final VoidCallback onOpen;
  final VoidCallback? onApprove;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final job = item.job;
    final label = '#${job.number} ${jobTitle(job)}';
    final (text, tone) = switch (item.kind) {
      WaitingKind.approval => (l10n.waitingApproval, Tone.purple),
      WaitingKind.conflict => (l10n.waitingConflict, Tone.danger),
      WaitingKind.login => (l10n.waitingLogin, Tone.warning),
      WaitingKind.question => (l10n.waitingQuestion, Tone.warning),
      WaitingKind.plan => (l10n.waitingPlan, Tone.purple),
    };
    final status = colors.tone(tone);
    return Container(
      key: const Key('waiting-item'),
      padding: const EdgeInsets.fromLTRB(12, 6, 6, 6),
      decoration: BoxDecoration(
        color: status.background,
        borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: status.foreground,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                Text(
                  text,
                  style: TextStyle(color: status.foreground, fontSize: 12),
                ),
              ],
            ),
          ),
          if (onApprove != null) ...[
            const SizedBox(width: 6),
            FilledButton(
              key: const Key('waiting-approve'),
              onPressed: onApprove,
              style: FilledButton.styleFrom(
                visualDensity: VisualDensity.compact,
              ),
              child: Text(l10n.waitingApprove),
            ),
          ],
          const SizedBox(width: 4),
          TextButton(
            key: const Key('waiting-open'),
            onPressed: onOpen,
            style: TextButton.styleFrom(
              visualDensity: VisualDensity.compact,
              foregroundColor: status.foreground,
            ),
            child: Text(l10n.threadActionOpen),
          ),
        ],
      ),
    );
  }
}
