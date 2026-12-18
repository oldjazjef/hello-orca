import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/runs/runs.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Short duration: “< 1 min”, “4 min”, “3 h”, “8 d”.
String compactDuration(AppLocalizations l10n, Duration duration) {
  final minutes = duration.inMinutes;
  if (minutes < 1) {
    return l10n.durationUnderMinute;
  }
  if (minutes < 60) {
    return l10n.durationMinutes(minutes);
  }
  final hours = minutes ~/ 60;
  return hours < 24
      ? l10n.durationHours(hours)
      : l10n.durationDays(hours ~/ 24);
}

/// One status line of a run: what it waits for, what it is doing or how it ended (like `runDetail` in the web app).
String runDetail(AppLocalizations l10n, RunItem item, DateTime now) {
  final job = item.job;
  final login = job.waitingForLogin;
  if (login != null) {
    return l10n.runsDetailLoggedOut(login.hostName);
  }
  if (job.status == JobStatus.waitingForInput && job.closedAt == null) {
    return l10n.runsDetailReplyNeeded;
  }
  if (job.closedAt == null) {
    switch (job.pendingDecision) {
      case PendingDecision.approval:
        return l10n.runsDetailApprovalNeeded;
      case PendingDecision.conflict:
        return l10n.runsDetailConflictNeeded;
      case null:
        break;
    }
  }
  if (item.group == RunGroup.resolved && job.closedAt != null) {
    final reason = job.closeReason;
    return reason == null || reason.isEmpty
        ? l10n.jobClosed
        : l10n.runsDetailClosedWithReason(reason);
  }
  final progress = jobProgressText(l10n, job, now);
  if (progress != null) {
    return progress;
  }
  if (job.status == JobStatus.failed) {
    final error = job.error;
    return error == null
        ? l10n.jobFailed
        : l10n.runsDetailFailedWithError(error);
  }
  if (job.status == JobStatus.succeeded &&
      job.changeSetStatus == ChangeSetStatus.open) {
    return l10n.runsDetailPrOpen;
  }
  return jobStatusDisplay(l10n, job).label;
}

/// The runs of a project, grouped like the web app's "Runs" sidebar: Active, Inactive, Resolved (collapsed).
/// Updates live with the jobs of the project chat; tapping opens the job's thread.
class RunsView extends StatefulWidget {
  const RunsView({
    required this.jobs,
    required this.onOpen,
    this.now,
    super.key,
  });

  final List<Job> jobs;
  final ValueChanged<String> onOpen;

  /// Fixed time for tests and screenshots; otherwise the clock (refreshed every 30 seconds).
  final DateTime? now;

  @override
  State<RunsView> createState() => _RunsViewState();
}

class _RunsViewState extends State<RunsView> {
  Timer? _ticker;
  bool _showResolved = false;

  @override
  void initState() {
    super.initState();
    if (widget.now == null) {
      _ticker = Timer.periodic(const Duration(seconds: 30), (_) {
        if (mounted) {
          setState(() {});
        }
      });
    }
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final now = widget.now ?? DateTime.now().toUtc();
    final groups = runGroups(widget.jobs, now);
    if (widget.jobs.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Text(
            l10n.runsEmpty,
            textAlign: TextAlign.center,
            style: TextStyle(color: colors.mutedForeground),
          ),
        ),
      );
    }
    final active = groups[RunGroup.active]!;
    final inactive = groups[RunGroup.inactive]!;
    final resolved = groups[RunGroup.resolved]!;
    return ListView(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
      children: [
        _GroupHeader(label: l10n.runsGroupActive, count: active.length),
        if (active.isEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 2, 4, 10),
            child: Text(
              l10n.runsEmptyActive,
              style: TextStyle(color: colors.mutedForeground),
            ),
          ),
        for (final item in active)
          _RunTile(item: item, now: now, onOpen: widget.onOpen),
        if (inactive.isNotEmpty) ...[
          _GroupHeader(label: l10n.runsGroupInactive, count: inactive.length),
          for (final item in inactive)
            _RunTile(item: item, now: now, onOpen: widget.onOpen),
        ],
        if (resolved.isNotEmpty) ...[
          _GroupHeader(label: l10n.runsGroupResolved, count: resolved.length),
          if (_showResolved)
            for (final item in resolved)
              _RunTile(item: item, now: now, onOpen: widget.onOpen),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: () => setState(() => _showResolved = !_showResolved),
              icon: Icon(_showResolved ? Icons.expand_less : Icons.expand_more),
              label: Text(
                _showResolved
                    ? l10n.runsHideResolved
                    : l10n.runsShowResolved(resolved.length),
              ),
            ),
          ),
        ],
      ],
    );
  }
}

class _GroupHeader extends StatelessWidget {
  const _GroupHeader({required this.label, required this.count});

  final String label;
  final int count;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 14, 4, 6),
      child: Text(
        '${label.toUpperCase()}  ·  $count',
        style: TextStyle(
          color: colors.mutedForeground,
          fontSize: 12,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.6,
        ),
      ),
    );
  }
}

class _RunTile extends StatelessWidget {
  const _RunTile({required this.item, required this.now, required this.onOpen});

  final RunItem item;
  final DateTime now;
  final ValueChanged<String> onOpen;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final job = item.job;
    final time = item.group == RunGroup.active && job.pendingDecision == null
        ? compactDuration(l10n, now.difference(job.startedAt ?? job.createdAt))
        : l10n.runsAgo(compactDuration(l10n, now.difference(item.lastChange)));
    final who = job.coordinator ? l10n.runsCoordinator : job.agentName;
    final badge = job.waitingForLogin != null
        ? l10n.runsBadgeLogin
        : item.attention && job.pendingDecision == PendingDecision.approval
        ? l10n.runsBadgeApproval
        : item.attention && job.pendingDecision == PendingDecision.conflict
        ? l10n.runsBadgeConflict
        : item.attention
        ? l10n.runsBadgeAttention
        : null;
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: OrcaCard(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
        onTap: () => onOpen(job.id),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: _RunIconView(icon: item.icon),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          jobTitle(item.titleJob),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        time,
                        style: TextStyle(
                          color: colors.mutedForeground,
                          fontSize: 12,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 2),
                  Text(
                    item.steps == 0
                        ? '$who ${jobNumberLabel(l10n, job)}'
                        : '$who ${jobNumberLabel(l10n, job)} · ${l10n.runsSteps(item.steps)}',
                    style: TextStyle(
                      color: colors.mutedForeground,
                      fontSize: 12,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    runDetail(l10n, item, now),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: colors.foreground),
                  ),
                  if (badge != null) ...[
                    const SizedBox(height: 6),
                    Pill(label: badge, tone: Tone.warning),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RunIconView extends StatelessWidget {
  const _RunIconView({required this.icon});

  final RunIcon icon;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return SizedBox.square(
      dimension: 18,
      child: switch (icon) {
        RunIcon.running => CircularProgressIndicator(
          strokeWidth: 2.2,
          color: colors.primary,
        ),
        RunIcon.attention => Icon(
          Icons.error,
          size: 18,
          color: colors.warning.foreground,
        ),
        RunIcon.waiting => Icon(
          Icons.schedule,
          size: 18,
          color: colors.mutedForeground,
        ),
        RunIcon.open => Icon(
          Icons.radio_button_unchecked,
          size: 18,
          color: colors.primary,
        ),
        RunIcon.failed => Icon(
          Icons.cancel,
          size: 18,
          color: colors.danger.foreground,
        ),
        RunIcon.done => Icon(
          Icons.check_circle,
          size: 18,
          color: colors.success.foreground,
        ),
        RunIcon.cancelled => Icon(
          Icons.block,
          size: 18,
          color: colors.mutedForeground,
        ),
      },
    );
  }
}
