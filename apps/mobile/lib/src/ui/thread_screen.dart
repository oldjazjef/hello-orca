import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/chain_limit_notice.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/knowledge_detail_screen.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/photo_picker.dart';
import 'package:orca_mobile/src/ui/save_as_knowledge_sheet.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/plan_card.dart';
import 'package:orca_mobile/src/ui/rich_body.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:orca_mobile/src/ui/work_steps.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';
import 'package:orca_mobile/src/chat/thread_work.dart';

/// Job thread: status, runner and output of the job (read-only, FR-MOB-06) and the approval of the change set
/// (FR-MOB-08).
class ThreadScreen extends StatefulWidget {
  const ThreadScreen({required this.chat, required this.jobId, super.key});

  final ProjectChatController chat;
  final String jobId;

  @override
  State<ThreadScreen> createState() => _ThreadScreenState();
}

/// More output pages than this are not loaded when opening; the view shows only the tail anyway.
const int _maxOutputPagesPerLoad = 20;

/// Number of output blocks kept in the tail of the output.
const int _outputTailLength = 200;

class _ThreadScreenState extends State<ThreadScreen> {
  JobDetail? _detail;
  JobStatus? _loadedStatus;
  final List<JobOutputEntry> _output = <JobOutputEntry>[];
  int _outputSeq = 0;
  bool _loadingOutput = false;
  bool _busy = false;
  bool _detailsOpen = false;
  OrcaException? _error;
  final GlobalKey _focusKey = GlobalKey();
  bool _scrolledToFocus = false;
  final ScrollController _scroll = ScrollController();

  ProjectChatController get _chat => widget.chat;

  /// Opens an entry named by a "Related knowledge" card.
  void _openHintEntry(KnowledgeHintEntry entry) => unawaited(
    openKnowledgeEntryById(
      context,
      ApiKnowledgeRepository(
        api: _chat.api,
        workspaceId: _chat.workspaceId,
        projectId: _chat.projectId,
      ),
      entryId: entry.entryId,
      kind: entry.kind,
      status: KnowledgeStatus.approved,
      title: entry.title,
      scope: entry.scope,
      projectId: entry.projectId,
      readOnly: _chat.readOnly,
    ),
  );

  /// Long press on a message: "Save as knowledge", only where the app may write (remote work on).
  VoidCallback? _messageMenu(ChatMessage message) =>
      _chat.readOnly || message.kind == ChatMessageKind.jobStatus
      ? null
      : () => unawaited(
          showMessageMenu(
            context,
            message: message,
            save: (message, kind, title) => _chat.api.knowledgeFromMessage(
              _chat.workspaceId,
              _chat.projectId,
              messageId: message.id,
              kind: kind,
              title: title,
            ),
          ),
        );

  @override
  void initState() {
    super.initState();
    _chat.addListener(_onChatChanged);
    _loadDetail();
  }

  @override
  void dispose() {
    _scroll.dispose();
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
      await _chat.loadChannel(detail.job.workThreadId);
      await _loadOutput();
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _error = exception);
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
      // The output is a bonus: on errors the last state stays visible.
    } finally {
      _loadingOutput = false;
    }
  }

  Future<void> _approveAndMerge() async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.approveAndMergeTitle),
        content: Text(l10n.approveAndMergeBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: Text(l10n.cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: Text(l10n.approveAndMerge),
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
        setState(() => _error = exception);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  /// In a work's thread a card stands for a step only on the step's root (not on each of its notes), never for the
  /// work itself; a job that is not loaded yet keeps its card.
  bool _showsCard(ChatMessage message, Job? work) {
    final jobId = message.jobId;
    if (jobId == null || jobId == work?.id || jobId == widget.jobId) {
      return false;
    }
    final job = _chat.jobById(jobId);
    return job == null || job.threadRootMessageId == message.id;
  }

  /// Replies go to this job's root: for a sub-task the server puts them in the work's thread and lets the sub-task
  /// continue.
  Future<void> _send(String body, List<PendingFile> files) async {
    final root = _detail?.job.threadRootMessageId;
    if (root == null) {
      return;
    }
    await _chat.send(body, threadId: root, files: files);
  }

  /// Opens another job of this work: the work itself replaces this screen (back to the work), a step opens on top.
  void _openJob(String jobId) {
    final target = _chat.jobById(jobId);
    final route = MaterialPageRoute<void>(
      builder: (_) => ThreadScreen(chat: _chat, jobId: jobId),
    );
    final navigator = Navigator.of(context);
    unawaited(
      target != null && target.id == _chat.jobById(widget.jobId)?.workJobId
          ? navigator.pushReplacement(route)
          : navigator.push(route),
    );
  }

  /// Brings the focused step's root into view. The list builds lazily: while the root is not built yet, jump
  /// towards the end of the thread (where new steps start) and try again on the next frame.
  void _scrollToFocus([int attempts = 0]) {
    if (_scrolledToFocus || !mounted) {
      return;
    }
    final focused = _focusKey.currentContext;
    if (focused != null) {
      _scrolledToFocus = true;
      unawaited(
        Scrollable.ensureVisible(
          focused,
          alignment: 0.2,
          duration: const Duration(milliseconds: 250),
        ),
      );
      return;
    }
    if (attempts < 5 && _scroll.hasClients) {
      _scroll.jumpTo(_scroll.position.maxScrollExtent);
      WidgetsBinding.instance.addPostFrameCallback(
        (_) => _scrollToFocus(attempts + 1),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final detail = _detail;
    // Prefer the live state of the job; the details (change set) come from the last load.
    final job = _chat.jobById(widget.jobId) ?? detail?.job;
    // A sub-task lives in its work's thread: show that thread with the sub-task's root in focus.
    final threadId = job?.workThreadId;
    final work = job?.workJobId == null ? job : _chat.jobById(job!.workJobId!);
    final focusRootId = job != null && job.isSubTask
        ? job.threadRootMessageId
        : null;
    final steps = work == null ? const <Job>[] : _chat.subTasksOf(work.id);
    final messages = threadId == null
        ? const <ChatMessage>[]
        : _chat.timeline(threadId).messages;
    if (focusRootId != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToFocus());
    }
    final pendingQuestion = messages.any(
      (message) => message.question?.status == QuestionStatus.pending,
    );
    // A reply to a finished job continues the work (same agent, same thread).
    final continues =
        job != null &&
        continuesOnReply(
          latestThreadJob(
            job,
            messages
                .map((message) => message.jobId)
                .whereType<String>()
                .map(_chat.jobById)
                .whereType<Job>(),
          ),
        );
    final attached = _attachedRoots(messages);
    final actions = job == null || detail == null
        ? const <ThreadAction>[]
        : _actions(l10n, job, detail, steps, pendingQuestion);
    return Scaffold(
      appBar: AppBar(
        title: Text(
          job == null ? l10n.taskTitle : l10n.taskTitleNumbered(job.number),
        ),
      ),
      body: JobLinks(
        has: (number) => _chat.jobByNumber(number) != null,
        open: (number) {
          if (_chat.jobByNumber(number) case final target?
              when target.id != widget.jobId) {
            _openJob(target.id);
          }
        },
        child: Column(
          children: [
            if (_error != null)
              MaterialBanner(
                backgroundColor: colors.danger.background,
                content: Text(
                  localizedErrorText(l10n, _error!),
                  style: TextStyle(color: colors.danger.foreground),
                ),
                actions: [
                  TextButton(onPressed: _loadDetail, child: Text(l10n.reload)),
                ],
              ),
            Expanded(
              child: detail == null || job == null
                  ? const Center(child: CircularProgressIndicator())
                  : ImageGallery(
                      images: chatGalleryImages(
                        messages,
                        images: _chat.imageBytes,
                        files: _chat.fileBytes,
                      ),
                      child: ListView(
                        controller: _scroll,
                        padding: const EdgeInsets.only(bottom: 8),
                        children: [
                          if (work != null && job.isSubTask)
                            _WorkBreadcrumb(
                              work: work,
                              onOpen: () => _openJob(work.id),
                            ),
                          if (steps.isNotEmpty)
                            _StepChips(
                              steps: steps,
                              currentId: job.id,
                              onOpen: _openJob,
                            ),
                          _JobHeader(
                            job: job,
                            chainActions: _chat.readOnly ? null : _chat,
                          ),
                          _Details(
                            open: _detailsOpen,
                            onToggle: () =>
                                setState(() => _detailsOpen = !_detailsOpen),
                            children: [
                              _JobFacts(
                                job: job,
                                runner: job.runnerId == null
                                    ? null
                                    : _chat.runnerById(job.runnerId!),
                              ),
                              const SizedBox(height: 12),
                              _ChangeSetCard(
                                detail: detail,
                                busy: _busy,
                                onApprove: _chat.readOnly
                                    ? null
                                    : _approveAndMerge,
                              ),
                              if (_output.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(top: 20),
                                  child: _OutputView(output: _output),
                                ),
                            ],
                          ),
                          const SizedBox(height: 12),
                          for (final message in messages)
                            MessageTile(
                              key: message.id == focusRootId ? _focusKey : null,
                              message: message,
                              job: message.jobId == null
                                  ? null
                                  : _chat.jobById(message.jobId!),
                              showJobCard: _showsCard(message, work),
                              cardOnly: attached.contains(message.id),
                              highlighted: message.id == focusRootId,
                              onOpenJob: _openJob,
                              onLongPress: _messageMenu(message),
                              imageLoader: _chat.imageBytes,
                              thumbnailLoader: _chat.imageThumbnail,
                              questionActions: _chat.readOnly ? null : _chat,
                              reviewActions: _chat.readOnly ? null : _chat,
                              chainActions: _chat.readOnly ? null : _chat,
                              hintActions: _chat.readOnly ? null : _chat,
                              onOpenKnowledgeEntry: _openHintEntry,
                              fileLoader: _chat.fileBytes,
                              filePreviewLoader: _chat.boardImageBytes,
                              planBuilder: (planId) => PlanCard(
                                planId: planId,
                                actions: _chat,
                                readOnly: _chat.readOnly,
                                revision: _chat.planRevision,
                              ),
                            ),
                        ],
                      ),
                    ),
            ),
            if (actions.isNotEmpty) _ActionBar(actions: actions, busy: _busy),
            if (_chat.readOnly)
              const ReadOnlyNotice()
            else
              Composer(
                candidates: _chat.candidates,
                contextCandidates: _chat.contextCandidates,
                onFocus: _chat.refreshCandidates,
                hintText: pendingQuestion
                    ? l10n.replyToAgentHint
                    : continues
                    ? l10n.replyToContinueHint
                    : l10n.replyInThreadHint,
                // Nothing may be sent without a loaded thread ID: the message would land in the main channel.
                onSend: detail == null ? null : _send,
                onPickFiles: () => pickPhotos(context),
              ),
          ],
        ),
      ),
    );
  }

  /// Roots of sub-tasks right below the human request that started them: they show only their card.
  Set<String> _attachedRoots(List<ChatMessage> messages) {
    final ids = <String>{};
    for (var index = 1; index < messages.length; index++) {
      final message = messages[index];
      final previous = messages[index - 1];
      final job = message.jobId == null ? null : _chat.jobById(message.jobId!);
      if (message.kind == ChatMessageKind.system &&
          job != null &&
          job.threadRootMessageId == message.id &&
          previous.kind == ChatMessageKind.human &&
          _normalized(previous.body).contains(_normalized(jobTitle(job)))) {
        ids.add(message.id);
      }
    }
    return ids;
  }

  /// What waits for the person in this thread, shown above the composer.
  List<ThreadAction> _actions(
    AppLocalizations l10n,
    Job job,
    JobDetail detail,
    List<Job> steps,
    bool pendingQuestion,
  ) {
    final actions = <ThreadAction>[];
    final changeSet = detail.changeSet;
    if (!_chat.readOnly &&
        changeSet != null &&
        changeSet.canApprove &&
        changeSet.status == ChangeSetStatus.open) {
      actions.add(
        ThreadAction(
          key: 'approve',
          text: l10n.threadActionApprove(job.number),
          tone: Tone.purple,
          button: l10n.approveAndMerge,
          primary: true,
          onPressed: _approveAndMerge,
        ),
      );
    } else if (job.pendingDecision != null) {
      actions.add(
        ThreadAction(
          key: 'decision',
          text: job.pendingDecision == PendingDecision.conflict
              ? l10n.threadActionConflict(job.number)
              : l10n.threadActionApprovalManual(job.number),
          tone: job.pendingDecision == PendingDecision.conflict
              ? Tone.danger
              : Tone.purple,
          button: l10n.threadActionShowDetails,
          onPressed: () => setState(() => _detailsOpen = true),
        ),
      );
    }
    // In the work's own thread: steps waiting for approval open in their thread, where they can be approved.
    if (!job.isSubTask) {
      for (final step in steps) {
        if (step.id != job.id && step.pendingDecision != null) {
          actions.add(
            ThreadAction(
              key: 'step-${step.number}',
              text: step.pendingDecision == PendingDecision.conflict
                  ? l10n.threadActionConflict(step.number)
                  : l10n.threadActionStepApproval(step.number),
              tone: step.pendingDecision == PendingDecision.conflict
                  ? Tone.danger
                  : Tone.purple,
              button: l10n.threadActionOpen,
              onPressed: () => _openJob(step.id),
            ),
          );
        }
      }
    }
    if (pendingQuestion) {
      actions.add(
        ThreadAction(
          key: 'question',
          text: l10n.agentWaitingBanner,
          tone: Tone.warning,
        ),
      );
    }
    return actions;
  }
}

/// Above a sub-task: "‹ Work › #12" back to the work's thread.
class _WorkBreadcrumb extends StatelessWidget {
  const _WorkBreadcrumb({required this.work, required this.onOpen});

  final Job work;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Material(
      color: colors.muted,
      child: InkWell(
        key: const Key('thread-breadcrumb'),
        onTap: onOpen,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(8, 10, 16, 10),
          child: Row(
            children: [
              Icon(Icons.chevron_left, color: colors.mutedForeground),
              const SizedBox(width: 4),
              Expanded(
                child: Text(
                  l10n.threadBreadcrumb(
                    '${jobNumberLabel(l10n, work)} ${jobTitle(work)}',
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: colors.foreground,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Steps of the work as chips: a tap opens the step in the work's thread.
class _StepChips extends StatelessWidget {
  const _StepChips({
    required this.steps,
    required this.currentId,
    required this.onOpen,
  });

  final List<Job> steps;
  final String currentId;
  final void Function(String jobId) onOpen;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Container(
      key: const Key('thread-steps'),
      decoration: BoxDecoration(
        color: colors.card,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      height: 48,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        children: [
          for (final step in steps)
            Padding(
              padding: const EdgeInsets.only(right: 6),
              child: _StepChip(
                step: step,
                current: step.id == currentId,
                label:
                    '#${step.number} ${stepNeedsYou(step) ? l10n.workWaitingOnYou : jobStatusDisplay(l10n, step).label}',
                onTap: () => onOpen(step.id),
              ),
            ),
        ],
      ),
    );
  }
}

class _StepChip extends StatelessWidget {
  const _StepChip({
    required this.step,
    required this.current,
    required this.label,
    required this.onTap,
  });

  final Job step;
  final bool current;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final tone = colors.tone(
      stepNeedsYou(step)
          ? Tone.purple
          : jobStatusDisplay(AppLocalizations.of(context), step).tone,
    );
    return Material(
      color: tone.background,
      shape: StadiumBorder(
        side: BorderSide(
          color: current ? tone.foreground : Colors.transparent,
          width: 1.5,
        ),
      ),
      child: InkWell(
        key: const Key('thread-step'),
        customBorder: const StadiumBorder(),
        onTap: current ? null : onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          child: Text(
            label,
            style: TextStyle(
              color: tone.foreground,
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
      ),
    );
  }
}

/// Header of the task: status, title, agent and team, progress, checks and errors. Branch, host and runner are in
/// the folded details.
class _JobHeader extends StatelessWidget {
  const _JobHeader({required this.job, this.chainActions});

  final ChainActions? chainActions;
  final Job job;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodyMedium?.copyWith(color: colors.mutedForeground);
    final now = DateTime.now().toUtc();
    final duration = jobDuration(l10n, job, now);
    final status = jobStatusDisplay(l10n, job);
    final progress = jobProgressText(l10n, job, now);
    final meta = [
      '@${job.agentHandle}',
      job.agentName,
      l10n.teamName(job.teamName),
      ?duration,
      ...job.repositoryAliases,
    ].join(' · ');
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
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
            '${jobNumberLabel(l10n, job)} ${jobTitle(job)}',
            style: textTheme.titleLarge?.copyWith(fontSize: 20),
          ),
          const SizedBox(height: 4),
          Text(meta, style: muted),
          const SizedBox(height: 8),
          if (progress != null)
            _MetaRow(label: l10n.metaProgress, value: progress),
          if (verifyText(l10n, job.verify) case final checks?)
            _MetaRow(
              label: l10n.metaChecks,
              value: checks,
              bad: job.verify?.ok == false,
            ),
          if (job.chainHeld) ChainLimitNotice(job: job, actions: chainActions),
          if (job.closedAt != null)
            _MetaRow(
              label: l10n.metaClosed,
              value: job.closeReason ?? l10n.closedByCoordinator,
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

/// Branch, model, attempt, host and runner of the task (inside the folded details).
class _JobFacts extends StatelessWidget {
  const _JobFacts({required this.job, required this.runner});

  final Job job;
  final Runner? runner;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final runnerLabel = runner == null
        ? null
        : runnerStateLabel(l10n, runner!.state);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _MetaRow(label: l10n.metaBranch, value: job.branch, mono: true),
        if (job.model != null)
          _MetaRow(label: l10n.metaModel, value: job.model!),
        if (job.effort != null)
          _MetaRow(label: l10n.metaEffort, value: job.effort!),
        if (job.usage case final usage?)
          _MetaRow(label: l10n.metaUsage, value: usageText(l10n, usage)),
        if (job.attempt > 1)
          _MetaRow(label: l10n.metaAttempt, value: '${job.attempt}'),
        if (job.hostName != null)
          _MetaRow(label: l10n.metaHost, value: job.hostName!),
        if (job.runnerOwnerName != null)
          _MetaRow(label: l10n.metaRunnerOwner, value: job.runnerOwnerName!),
        if (runnerLabel != null)
          _MetaRow(label: l10n.metaRunner, value: runnerLabel),
      ],
    );
  }
}

/// Folded section "Details: branch, host, change set, output"; open, it shows [children].
class _Details extends StatelessWidget {
  const _Details({
    required this.open,
    required this.onToggle,
    required this.children,
  });

  final bool open;
  final VoidCallback onToggle;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Container(
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            key: const Key('job-details-toggle'),
            onTap: onToggle,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 16, 10),
              child: Row(
                children: [
                  Icon(
                    open ? Icons.expand_more : Icons.chevron_right,
                    color: colors.mutedForeground,
                  ),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Text(
                      AppLocalizations.of(context).threadDetails,
                      style: TextStyle(
                        color: colors.mutedForeground,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (open)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: children,
              ),
            ),
        ],
      ),
    );
  }
}

/// Something in this thread that waits for the person: shown above the composer, so it needs no scrolling up.
class ThreadAction {
  const ThreadAction({
    required this.key,
    required this.text,
    required this.tone,
    this.button,
    this.primary = false,
    this.onPressed,
  });

  final String key;
  final String text;
  final Tone tone;
  final String? button;
  final bool primary;
  final VoidCallback? onPressed;
}

/// The bar above the composer with [actions] (approve and merge, step approvals, questions, plans).
class _ActionBar extends StatelessWidget {
  const _ActionBar({required this.actions, required this.busy});

  final List<ThreadAction> actions;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Container(
      key: const Key('thread-actions'),
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: Column(
        children: [
          for (final action in actions)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Container(
                padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
                decoration: BoxDecoration(
                  color: colors.tone(action.tone).background,
                  borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        action.text,
                        style: TextStyle(
                          color: colors.tone(action.tone).foreground,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    if (action.button case final label?) ...[
                      const SizedBox(width: 8),
                      if (action.primary)
                        FilledButton(
                          key: Key('thread-action-${action.key}'),
                          onPressed: busy ? null : action.onPressed,
                          child: Text(label),
                        )
                      else
                        OutlinedButton(
                          key: Key('thread-action-${action.key}'),
                          onPressed: action.onPressed,
                          child: Text(label),
                        ),
                    ],
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Lower case, single spaces: to compare a task text with the request that started it.
String _normalized(String text) =>
    text.toLowerCase().replaceAll(RegExp(r'\s+'), ' ').trim();

class _MetaRow extends StatelessWidget {
  const _MetaRow({
    required this.label,
    required this.value,
    this.mono = false,
    this.bad = false,
  });

  final String label;
  final String value;
  final bool mono;

  /// Shown in the error color (e.g. checks that stayed red).
  final bool bad;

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
                : Text(
                    value,
                    style: bad ? TextStyle(color: colors.destructive) : null,
                  ),
          ),
        ],
      ),
    );
  }
}

/// Change set of the task (FR-MERGE-02): repositories with PR links and “Approve and merge” (FR-MOB-08).
class _ChangeSetCard extends StatelessWidget {
  const _ChangeSetCard({
    required this.detail,
    required this.busy,
    required this.onApprove,
  });

  final JobDetail detail;
  final bool busy;

  /// `null`: the project is read-only in the app (remote work off), no approve button.
  final VoidCallback? onApprove;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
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
              Text(l10n.changeSetTitle, style: textTheme.titleSmall),
              const SizedBox(width: 8),
              if (changeSet != null)
                Pill(
                  label: changeSetLabel(l10n, changeSet.status),
                  tone: changeSetTone(changeSet.status),
                ),
            ],
          ),
          const SizedBox(height: 8),
          if (detail.repositories.isEmpty)
            Text(l10n.noResultsYet, style: muted)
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
                          Text(
                            l10n.pullRequestNumber('${repository.prNumber}'),
                            style: muted,
                          ),
                        ],
                      ],
                    ),
                    if (repositoryNote(l10n, repository).isNotEmpty)
                      Text(repositoryNote(l10n, repository), style: muted),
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
              onApprove != null &&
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
                  label: Text(l10n.approveAndMerge),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Live output of the job (tail), dark like a terminal.
class _OutputView extends StatelessWidget {
  const _OutputView({required this.output});

  final List<JobOutputEntry> output;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          AppLocalizations.of(context).outputTitle,
          style: Theme.of(context).textTheme.titleSmall,
        ),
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
