import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/plan_dialog.dart';

/// Job-Thread: Status, Runner und Ausgabe des Jobs (nur lesend, FR-MOB-06) sowie die Freigabe des Change Sets (FR-MOB-08).
class ThreadScreen extends StatefulWidget {
  const ThreadScreen({required this.chat, required this.jobId, super.key});

  final ProjectChatController chat;
  final String jobId;

  @override
  State<ThreadScreen> createState() => _ThreadScreenState();
}

/// Mehr Ausgabe-Seiten als diese Zahl werden beim Öffnen nicht geladen; die Anzeige zeigt ohnehin nur den Schluss.
const int _maxOutputPagesPerLoad = 20;

/// Anzahl der Ausgabe-Blöcke, die im Schluss der Ausgabe gehalten werden.
const int _outputTailLength = 200;

class _ThreadScreenState extends State<ThreadScreen> {
  JobDetail? _detail;
  JobStatus? _loadedStatus;
  final List<JobOutputEntry> _output = <JobOutputEntry>[];
  int _outputSeq = 0;
  bool _loadingOutput = false;
  bool _busy = false;
  String? _error;

  ProjectChatController get _chat => widget.chat;

  @override
  void initState() {
    super.initState();
    _chat.addListener(_onChatChanged);
    _loadDetail();
  }

  @override
  void dispose() {
    _chat.removeListener(_onChatChanged);
    super.dispose();
  }

  void _onChatChanged() {
    if (!mounted) {
      return;
    }
    if (_chat.latestOutputSeq(widget.jobId) > _outputSeq) {
      _loadOutput();
    }
    final status = _chat.jobById(widget.jobId)?.status;
    if (status != null && status != _loadedStatus) {
      _loadDetail();
    }
    setState(() {});
  }

  Future<void> _loadDetail() async {
    try {
      final detail = await _chat.api.getJob(
        _chat.workspaceId,
        _chat.projectId,
        widget.jobId,
      );
      if (!mounted) {
        return;
      }
      setState(() {
        _detail = detail;
        _loadedStatus = detail.job.status;
        _error = null;
      });
      await _chat.loadChannel(detail.job.threadRootMessageId);
      await _loadOutput();
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _error = exception.message);
      }
    }
  }

  Future<void> _loadOutput() async {
    if (_loadingOutput) {
      return;
    }
    _loadingOutput = true;
    try {
      var after = _outputSeq;
      for (var page = 0; page < _maxOutputPagesPerLoad; page++) {
        final result = await _chat.api.jobOutput(
          _chat.workspaceId,
          _chat.projectId,
          widget.jobId,
          afterSeq: after,
        );
        if (!mounted) {
          return;
        }
        _output.addAll(result.entries);
        if (_output.length > _outputTailLength) {
          _output.removeRange(0, _output.length - _outputTailLength);
        }
        if (result.entries.isNotEmpty) {
          _outputSeq = result.entries.last.seq;
        }
        final next = result.nextAfterSeq;
        if (next == null) {
          break;
        }
        after = next;
      }
      if (mounted) {
        setState(() {});
      }
    } on OrcaException {
      // Die Ausgabe ist eine Zugabe: bei Fehlern bleibt der letzte Stand sichtbar.
    } finally {
      _loadingOutput = false;
    }
  }

  Future<void> _approveAndMerge() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Freigeben und mergen?'),
        content: const Text(
          'Die Pull Requests dieses Jobs werden in der Merge-Reihenfolge des Projekts gemergt.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Abbrechen'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Freigeben und mergen'),
          ),
        ],
      ),
    );
    if (confirmed != true) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _chat.api.approveAndMerge(
        _chat.workspaceId,
        _chat.projectId,
        widget.jobId,
      );
      await _loadDetail();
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

  Future<void> _send(String body) async {
    final root = _detail?.job.threadRootMessageId;
    if (root == null) {
      return;
    }
    await _chat.send(body, threadId: root);
  }

  @override
  Widget build(BuildContext context) {
    final detail = _detail;
    final title = detail == null ? 'Job' : 'Job #${detail.job.number}';
    final threadId = detail?.job.threadRootMessageId;
    final messages = threadId == null
        ? const <ChatMessage>[]
        : _chat.timeline(threadId).messages;
    final pendingQuestion = messages.any(
      (message) => message.question?.status == QuestionStatus.pending,
    );
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: Column(
        children: [
          if (_error != null)
            MaterialBanner(
              content: Text(_error!),
              actions: [
                TextButton(
                  onPressed: _loadDetail,
                  child: const Text('Erneut laden'),
                ),
              ],
            ),
          if (detail != null)
            _JobPanel(
              detail: detail,
              runner: detail.job.runnerId == null
                  ? null
                  : _chat.runnerById(detail.job.runnerId!),
              output: _output,
              busy: _busy,
              onApprove: _approveAndMerge,
            )
          else
            const LinearProgressIndicator(),
          Expanded(
            child: ListView.builder(
              reverse: true,
              padding: const EdgeInsets.symmetric(vertical: 8),
              itemCount: messages.length,
              itemBuilder: (context, index) {
                final message = messages[messages.length - 1 - index];
                return MessageTile(
                  message: message,
                  onOpenPlan: (planId) =>
                      showPlanDialog(context, chat: _chat, planId: planId),
                );
              },
            ),
          ),
          if (pendingQuestion)
            Container(
              width: double.infinity,
              color: Theme.of(context).colorScheme.tertiaryContainer,
              padding: const EdgeInsets.all(8),
              child: const Text(
                'Der Agent wartet auf deine Antwort. Sende sie unten in diesem Thread.',
              ),
            ),
          Composer(
            candidates: _chat.candidates,
            hintText: pendingQuestion
                ? 'Antwort an den Agenten'
                : 'Nachricht in diesem Thread',
            // Ohne geladene Thread-ID darf nichts gesendet werden: sonst landete die Nachricht im Hauptkanal.
            onSend: detail == null ? null : _send,
          ),
        ],
      ),
    );
  }
}

class _JobPanel extends StatelessWidget {
  const _JobPanel({
    required this.detail,
    required this.runner,
    required this.output,
    required this.busy,
    required this.onApprove,
  });

  final JobDetail detail;
  final Runner? runner;
  final List<JobOutputEntry> output;
  final bool busy;
  final VoidCallback onApprove;

  @override
  Widget build(BuildContext context) {
    final job = detail.job;
    final changeSet = detail.changeSet;
    final theme = Theme.of(context);
    return ExpansionTile(
      initiallyExpanded: true,
      title: Row(
        children: [
          Chip(label: Text(_statusLabel(job.status))),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              '@${job.agentHandle} · ${job.teamName}',
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
      childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
      expandedCrossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(job.instruction, maxLines: 4, overflow: TextOverflow.ellipsis),
        const SizedBox(height: 8),
        if (job.queueReason != null) Text('Warteschlange: ${job.queueReason}'),
        if (job.error != null)
          Text(
            'Fehler: ${job.error}',
            style: TextStyle(color: theme.colorScheme.error),
          ),
        Text('Runner: ${runner == null ? 'unbekannt' : _runnerLabel(runner!)}'),
        if (job.hostName != null)
          Text(
            'Host: ${job.hostName}${job.runnerOwnerName == null ? '' : ' (${job.runnerOwnerName})'}',
          ),
        Text('Branch: ${job.branch}'),
        if (changeSet != null) ...[
          const SizedBox(height: 8),
          Text(
            'Change Set: ${_changeSetLabel(changeSet.status)}',
            style: theme.textTheme.labelLarge,
          ),
          if (changeSet.error != null) Text(changeSet.error!),
          if (changeSet.canApprove && changeSet.status == ChangeSetStatus.open)
            Align(
              alignment: Alignment.centerLeft,
              child: FilledButton.icon(
                onPressed: busy ? null : onApprove,
                icon: const Icon(Icons.merge_type),
                label: const Text('Freigeben und mergen'),
              ),
            ),
        ],
        if (output.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text('Ausgabe (Schluss)', style: theme.textTheme.labelLarge),
          Container(
            constraints: const BoxConstraints(maxHeight: 160),
            width: double.infinity,
            padding: const EdgeInsets.all(8),
            color: theme.colorScheme.surfaceContainerHighest,
            child: SingleChildScrollView(
              reverse: true,
              child: Text.rich(
                TextSpan(
                  style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
                  children: [
                    for (final entry in output)
                      for (final chunk in entry.chunks)
                        TextSpan(
                          text: chunk.text,
                          style: chunk.kind == JobOutputKind.error
                              ? TextStyle(color: theme.colorScheme.error)
                              : null,
                        ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ],
    );
  }
}

String _statusLabel(JobStatus status) => switch (status) {
  JobStatus.queued => 'In Warteschlange',
  JobStatus.assigned => 'Zugewiesen',
  JobStatus.running => 'Läuft',
  JobStatus.waitingForInput => 'Wartet auf Antwort',
  JobStatus.succeeded => 'Erfolgreich',
  JobStatus.failed => 'Fehlgeschlagen',
  JobStatus.cancelled => 'Abgebrochen',
};

String _changeSetLabel(ChangeSetStatus status) => switch (status) {
  ChangeSetStatus.open => 'Wartet auf Freigabe',
  ChangeSetStatus.approved => 'Freigegeben',
  ChangeSetStatus.merging => 'Wird gemergt',
  ChangeSetStatus.merged => 'Gemergt',
  ChangeSetStatus.partiallyMerged => 'Teilweise gemergt',
  ChangeSetStatus.conflict => 'Konflikt',
  ChangeSetStatus.failed => 'Merge fehlgeschlagen',
  ChangeSetStatus.closed => 'Geschlossen',
};

String _runnerLabel(Runner runner) => switch (runner.state) {
  RunnerState.starting => 'startet',
  RunnerState.running => 'läuft',
  RunnerState.stopped => 'gestoppt',
  RunnerState.failed => 'fehlgeschlagen',
};
