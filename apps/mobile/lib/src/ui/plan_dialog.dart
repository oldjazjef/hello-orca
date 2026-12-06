import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/core/errors.dart';

/// Zeigt einen Koordinator-Plan mit Teilaufgaben. Freigabe und Ablehnung nur, wenn der Server sie erlaubt (FR-MOB-08).
Future<void> showPlanDialog(
  BuildContext context, {
  required ProjectChatController chat,
  required String planId,
}) {
  return showDialog<void>(
    context: context,
    builder: (_) => _PlanDialog(chat: chat, planId: planId),
  );
}

class _PlanDialog extends StatefulWidget {
  const _PlanDialog({required this.chat, required this.planId});

  final ProjectChatController chat;
  final String planId;

  @override
  State<_PlanDialog> createState() => _PlanDialogState();
}

class _PlanDialogState extends State<_PlanDialog> {
  late Future<Plan> _plan = _load();
  String? _error;
  bool _busy = false;

  Future<Plan> _load() => widget.chat.api.getPlan(
    widget.chat.workspaceId,
    widget.chat.projectId,
    widget.planId,
  );

  Future<void> _decide({required bool approve}) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final api = widget.chat.api;
      final plan = approve
          ? await api.approvePlan(
              widget.chat.workspaceId,
              widget.chat.projectId,
              widget.planId,
            )
          : await api.rejectPlan(
              widget.chat.workspaceId,
              widget.chat.projectId,
              widget.planId,
            );
      if (mounted) {
        setState(() => _plan = Future.value(plan));
      }
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _error = exception.message);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Koordinator-Plan'),
      content: SizedBox(
        width: 420,
        child: FutureBuilder<Plan>(
          future: _plan,
          builder: (context, snapshot) {
            final error = snapshot.error;
            if (error != null) {
              return Text(
                error is OrcaException
                    ? error.message
                    : 'Der Plan konnte nicht geladen werden.',
              );
            }
            final plan = snapshot.data;
            if (plan == null) {
              return const Center(child: CircularProgressIndicator());
            }
            return SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(plan.summary),
                  const SizedBox(height: 8),
                  Text(
                    'Status: ${_statusLabel(plan.status)}',
                    style: Theme.of(context).textTheme.labelLarge,
                  ),
                  const Divider(),
                  for (final task in plan.tasks)
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text(task.targetName),
                      subtitle: Text(task.instruction),
                      trailing: task.jobNumber == null
                          ? null
                          : Text('#${task.jobNumber}'),
                    ),
                  if (_error != null) ...[
                    const SizedBox(height: 8),
                    Text(
                      _error!,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ],
                ],
              ),
            );
          },
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Schliessen'),
        ),
        FutureBuilder<Plan>(
          future: _plan,
          builder: (context, snapshot) {
            final plan = snapshot.data;
            if (plan == null ||
                !plan.canApprove ||
                plan.status != PlanStatus.proposed) {
              return const SizedBox.shrink();
            }
            return Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextButton(
                  onPressed: _busy ? null : () => _decide(approve: false),
                  child: const Text('Ablehnen'),
                ),
                FilledButton(
                  onPressed: _busy ? null : () => _decide(approve: true),
                  child: const Text('Freigeben'),
                ),
              ],
            );
          },
        ),
      ],
    );
  }
}

String _statusLabel(PlanStatus status) => switch (status) {
  PlanStatus.proposed => 'Wartet auf Freigabe',
  PlanStatus.approved => 'Freigegeben',
  PlanStatus.rejected => 'Abgelehnt',
  PlanStatus.executing => 'Läuft',
  PlanStatus.done => 'Abgeschlossen',
  PlanStatus.failed => 'Fehlgeschlagen',
};
