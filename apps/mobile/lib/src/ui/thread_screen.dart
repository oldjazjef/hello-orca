import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/photo_picker.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/plan_card.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';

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

  Future<void> _send(String body, List<PendingFile> files) async {
    final root = _detail?.job.threadRootMessageId;
    if (root == null) {
      return;
    }
    await _chat.send(body, threadId: root, files: files);
  }

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final detail = _detail;
    // Live-Stand des Jobs bevorzugen; die Details (Change Set) kommen aus dem letzten Laden.
    final job = _chat.jobById(widget.jobId) ?? detail?.job;
    final threadId = job?.threadRootMessageId;
    final messages = threadId == null
        ? const <ChatMessage>[]
        : _chat.timeline(threadId).messages;
    final pendingQuestion = messages.any(
      (message) => message.question?.status == QuestionStatus.pending,
    );
    return Scaffold(
      appBar: AppBar(
        title: Text(job == null ? 'Auftrag' : 'Auftrag #${job.number}'),
      ),
      body: Column(
        children: [
          if (_error != null)
            MaterialBanner(
              backgroundColor: colors.danger.background,
              content: Text(
                _error!,
                style: TextStyle(color: colors.danger.foreground),
              ),
              actions: [
                TextButton(
                  onPressed: _loadDetail,
                  child: const Text('Erneut laden'),
                ),
              ],
            ),
          Expanded(
            child: detail == null || job == null
                ? const Center(child: CircularProgressIndicator())
                : ListView(
                    padding: const EdgeInsets.only(bottom: 8),
                    children: [
                      _JobHeader(
                        job: job,
                        detail: detail,
                        runner: job.runnerId == null
                            ? null
                            : _chat.runnerById(job.runnerId!),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                        child: _ChangeSetCard(
                          detail: detail,
                          busy: _busy,
                          onApprove: _approveAndMerge,
                        ),
                      ),
                      if (_output.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(16, 20, 16, 0),
                          child: _OutputView(output: _output),
                        ),
                      const SizedBox(height: 12),
                      for (final message in messages)
                        MessageTile(
                          message: message,
                          job: message.jobId == null
                              ? null
                              : _chat.jobById(message.jobId!),
                          showJobCard: message.jobId != widget.jobId,
                          imageLoader: _chat.imageBytes,
                          questionActions: _chat,
                          fileLoader: _chat.fileBytes,
                          planBuilder: (planId) => PlanCard(
                            planId: planId,
                            actions: _chat,
                            revision: _chat.planRevision,
                          ),
                        ),
                    ],
                  ),
          ),
          if (pendingQuestion)
            Container(
              width: double.infinity,
              color: colors.warning.background,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              child: Text(
                'Der Agent wartet auf deine Antwort. Sende sie unten in diesem Thread.',
                style: TextStyle(
                  color: colors.warning.foreground,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          Composer(
            candidates: _chat.candidates,
            hintText: pendingQuestion
                ? 'Antwort an den Agenten …'
                : 'Im Thread antworten …',
            // Ohne geladene Thread-ID darf nichts gesendet werden: sonst landete die Nachricht im Hauptkanal.
            onSend: detail == null ? null : _send,
            onPickFiles: () => pickPhotos(context),
          ),
        ],
      ),
    );
  }
}

/// Kopf des Auftrags: Status, Titel, Agent und Team, Branch, Host und Runner.
class _JobHeader extends StatelessWidget {
  const _JobHeader({
    required this.job,
    required this.detail,
    required this.runner,
  });

  final Job job;
  final JobDetail detail;
  final Runner? runner;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodyMedium?.copyWith(color: colors.mutedForeground);
    final now = DateTime.now().toUtc();
    final duration = jobDuration(job, now);
    final status = jobStatusDisplay(job);
    final progress = jobProgressText(job, now);
    final meta = [
      '@${job.agentHandle}',
      job.agentName,
      'Team ${job.teamName}',
      ?duration,
      ...job.repositoryAliases,
    ].join(' · ');
    final runnerLabel = runner == null ? null : _runnerLabel(runner!);
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
      decoration: BoxDecoration(
        color: colors.card,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Pill(label: status.label, tone: status.tone),
          const SizedBox(height: 8),
          Text(
            '${jobNumberLabel(job)} ${jobTitle(job)}',
            style: textTheme.titleLarge?.copyWith(fontSize: 20),
          ),
          const SizedBox(height: 4),
          Text(meta, style: muted),
          const SizedBox(height: 12),
          if (progress != null) _MetaRow(label: 'Stand', value: progress),
          _MetaRow(label: 'Branch', value: job.branch, mono: true),
          if (job.model != null) _MetaRow(label: 'Modell', value: job.model!),
          if (job.attempt > 1)
            _MetaRow(label: 'Versuch', value: '${job.attempt}'),
          if (job.hostName != null)
            _MetaRow(label: 'Host', value: job.hostName!),
          if (job.runnerOwnerName != null)
            _MetaRow(label: 'Runner-Besitzer', value: job.runnerOwnerName!),
          if (runnerLabel != null)
            _MetaRow(label: 'Runner', value: runnerLabel),
          if (job.closedAt != null)
            _MetaRow(
              label: 'Geschlossen',
              value: job.closeReason ?? 'vom Koordinator',
            ),
          if (job.error != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                job.error!,
                style: TextStyle(color: colors.destructive),
              ),
            ),
        ],
      ),
    );
  }
}

class _MetaRow extends StatelessWidget {
  const _MetaRow({required this.label, required this.value, this.mono = false});

  final String label;
  final String value;
  final bool mono;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 130,
            child: Text(label, style: TextStyle(color: colors.mutedForeground)),
          ),
          Expanded(
            child: mono
                ? Align(
                    alignment: Alignment.centerLeft,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 1,
                      ),
                      decoration: BoxDecoration(
                        color: colors.muted,
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: Text(
                        value,
                        style: const TextStyle(fontFamily: 'monospace'),
                      ),
                    ),
                  )
                : Text(value),
          ),
        ],
      ),
    );
  }
}

/// Change Set des Auftrags (FR-MERGE-02): Repositories mit PR-Links und «Freigeben und mergen» (FR-MOB-08).
class _ChangeSetCard extends StatelessWidget {
  const _ChangeSetCard({
    required this.detail,
    required this.busy,
    required this.onApprove,
  });

  final JobDetail detail;
  final bool busy;
  final VoidCallback onApprove;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final changeSet = detail.changeSet;
    final muted = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    return OrcaCard(
      key: const Key('change-set'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('Change Set', style: textTheme.titleSmall),
              const SizedBox(width: 8),
              if (changeSet != null)
                Pill(
                  label: changeSetLabel(changeSet.status),
                  tone: changeSetTone(changeSet.status),
                ),
            ],
          ),
          const SizedBox(height: 8),
          if (detail.repositories.isEmpty)
            Text('Noch keine Ergebnisse.', style: muted)
          else
            for (final repository in detail.repositories)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(
                          Icons.call_split,
                          size: 16,
                          color: colors.mutedForeground,
                        ),
                        const SizedBox(width: 6),
                        Text(
                          repository.alias,
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                        if (repository.prNumber != null) ...[
                          const SizedBox(width: 6),
                          Text('PR #${repository.prNumber}', style: muted),
                        ],
                      ],
                    ),
                    if (repositoryNote(repository).isNotEmpty)
                      Text(repositoryNote(repository), style: muted),
                    if (repository.pullRequestUrl ?? repository.compareUrl
                        case final url?)
                      SelectableText(
                        url,
                        style: textTheme.bodySmall?.copyWith(
                          color: colors.primary,
                        ),
                      ),
                    if (repository.error ?? repository.mergeError
                        case final error?)
                      Text(error, style: TextStyle(color: colors.destructive)),
                  ],
                ),
              ),
          if (changeSet?.error case final error?)
            Text(error, style: TextStyle(color: colors.destructive)),
          if (changeSet != null &&
              changeSet.canApprove &&
              changeSet.status == ChangeSetStatus.open)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  key: const Key('approve-change-set'),
                  onPressed: busy ? null : onApprove,
                  icon: const Icon(Icons.merge_type, size: 18),
                  label: const Text('Freigeben und mergen'),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Live-Ausgabe des Jobs (Schluss), dunkel wie ein Terminal.
class _OutputView extends StatelessWidget {
  const _OutputView({required this.output});

  final List<JobOutputEntry> output;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Ausgabe', style: Theme.of(context).textTheme.titleSmall),
        const SizedBox(height: 8),
        Container(
          constraints: const BoxConstraints(maxHeight: 260),
          width: double.infinity,
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: colors.terminalBackground,
            borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
          ),
          child: SingleChildScrollView(
            reverse: true,
            child: Text.rich(
              TextSpan(
                style: TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 12,
                  height: 1.45,
                  color: colors.terminalForeground,
                ),
                children: [
                  for (final entry in output)
                    for (final chunk in entry.chunks)
                      TextSpan(
                        text: chunk.text,
                        style: switch (chunk.kind) {
                          JobOutputKind.error => TextStyle(
                            color: colors.terminalError,
                          ),
                          JobOutputKind.tool => TextStyle(
                            color: colors.terminalMuted,
                          ),
                          JobOutputKind.status => TextStyle(
                            color: colors.terminalAccent,
                          ),
                          JobOutputKind.text => null,
                        },
                      ),
                ],
              ),
            ),
          ),
        ),
      ],
    );
  }
}

String _runnerLabel(Runner runner) => switch (runner.state) {
  RunnerState.starting => 'startet',
  RunnerState.running => 'läuft',
  RunnerState.stopped => 'gestoppt',
  RunnerState.failed => 'fehlgeschlagen',
};
