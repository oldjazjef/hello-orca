import 'dart:async';

import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/session_cookie.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/realtime/project_stream.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/boards_tab.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/files_view.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/knowledge_detail_screen.dart';
import 'package:orca_mobile/src/ui/knowledge_view.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/photo_picker.dart';
import 'package:orca_mobile/src/ui/plan_card.dart';
import 'package:orca_mobile/src/ui/rich_body.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/runs_view.dart';
import 'package:orca_mobile/src/ui/waiting_bar.dart';
import 'package:orca_mobile/src/ui/save_as_knowledge_sheet.dart';
import 'package:orca_mobile/src/ui/settings/project_sections.dart';
import 'package:orca_mobile/src/ui/settings/project_settings_screen.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/thread_screen.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';
import 'package:share_plus/share_plus.dart';

/// Project chat with the main channel, job threads and live updates (FR-MOB-05, FR-MOB-06).
class ProjectChatScreen extends StatefulWidget {
  const ProjectChatScreen({
    required this.state,
    required this.workspaceId,
    required this.project,
    this.initialChatId,
    this.canAdmin = false,
    super.key,
  });

  final AppState state;
  final String workspaceId;
  final Project project;

  /// A separate chat to show first (a tapped notification); `null` = main chat.
  final String? initialChatId;

  /// Owner or admin of the workspace: sees all sections of the settings.
  final bool canAdmin;

  @override
  State<ProjectChatScreen> createState() => _ProjectChatScreenState();
}

class _ProjectChatScreenState extends State<ProjectChatScreen> {
  late final ProjectChatController _chat = ProjectChatController(
    api: widget.state.api!,
    workspaceId: widget.workspaceId,
    projectId: widget.project.id,
    readOnly: !widget.project.remoteWorkAllowed,
  );

  /// The project as last changed in the settings (remote work).
  late Project _project = widget.project;
  ProjectStream? _stream;
  StreamSubscription<ProjectServerMessage>? _events;
  StreamSubscription<StreamState>? _states;
  bool _wasDisconnected = false;

  /// Open tab: chat, runs, board, files, knowledge.
  int _tab = 0;

  /// Tabs opened so far; board and files load only once they are opened.
  final Set<int> _visited = <int>{0, 1};
  int _boardKey = 0;
  int _filesKey = 0;

  /// Proposed knowledge entries that wait for a review (badge of the knowledge tab).
  int _reviewCount = 0;

  /// The past day the knowledge tab shows (`2026-03-01`); `null` = today.
  String? _asOf;
  bool _exporting = false;

  /// Counts up when the server announced `knowledgeChanged`: the knowledge list reloads.
  int _knowledgeRevision = 0;

  /// Counts up when the server announced `knowledgeSourcesChanged`: sources, runs and documents reload.
  int _sourcesRevision = 0;

  late final ApiKnowledgeRepository _knowledge = ApiKnowledgeRepository(
    api: widget.state.api!,
    workspaceId: widget.workspaceId,
    projectId: widget.project.id,
  );

  @override
  void initState() {
    super.initState();
    _chat.addListener(() {
      if (mounted) {
        setState(() {});
      }
    });
    unawaited(
      _chat.loadOverview().then((_) async {
        if (widget.initialChatId case final chatId?) {
          await _chat.selectChat(chatId);
        }
      }),
    );
    _startStream();
    unawaited(_loadReviewCount());
  }

  Future<void> _loadReviewCount() async {
    try {
      final count = await _knowledge.reviewCount();
      if (mounted) {
        setState(() => _reviewCount = count);
      }
    } on OrcaException {
      // The badge stays as it was; an older server has no knowledge base.
    }
  }

  void _onEvent(ProjectServerMessage event) {
    _chat.handleEvent(event);
    if (event is KnowledgeChangedEvent &&
        event.projectId == widget.project.id) {
      setState(() => _knowledgeRevision++);
      unawaited(_loadReviewCount());
    }
    if (event is KnowledgeSourcesChangedEvent &&
        event.projectId == widget.project.id) {
      setState(() => _sourcesRevision++);
    }
  }

  Future<KnowledgeEntry> _saveAsKnowledge(
    ChatMessage message,
    KnowledgeKind kind,
    String? title,
  ) async {
    final entry = await _chat.api.knowledgeFromMessage(
      widget.workspaceId,
      widget.project.id,
      messageId: message.id,
      kind: kind,
      title: title,
    );
    unawaited(_loadReviewCount());
    return entry;
  }

  /// Opens an entry named by a "Related knowledge" card.
  void _openHintEntry(KnowledgeHintEntry entry) => unawaited(
    openKnowledgeEntryById(
      context,
      _knowledge,
      entryId: entry.entryId,
      kind: entry.kind,
      status: KnowledgeStatus.approved,
      title: entry.title,
      scope: entry.scope,
      projectId: entry.projectId,
      readOnly: _chat.readOnly,
    ),
  );

  /// Long press on a message: only where the app may write (remote work on).
  VoidCallback? _messageMenu(ChatMessage message) =>
      _chat.readOnly || message.kind == ChatMessageKind.jobStatus
      ? null
      : () => unawaited(
          showMessageMenu(context, message: message, save: _saveAsKnowledge),
        );

  void _startStream() {
    final api = widget.state.api;
    final cookie = api?.sessionCookie;
    if (api == null || cookie == null) {
      return;
    }
    final stream = ProjectStream(
      uri: api.streamUri,
      // Native clients send cookie and origin themselves; the server checks the origin against the instance.
      headers: {'cookie': sessionCookieHeader(cookie), 'origin': api.origin},
      connect: widget.state.liveConnector,
    )..subscribe([widget.project.id]);
    _stream = stream;
    _events = stream.events.listen(_onEvent);
    _states = stream.states.listen((state) {
      _chat.setLive(connected: state == StreamState.connected);
      if (state == StreamState.reconnecting) {
        _wasDisconnected = true;
      } else if (state == StreamState.connected && _wasDisconnected) {
        // Events are missing after a disconnect: reload the loaded channels completely.
        _wasDisconnected = false;
        unawaited(_chat.refreshLoaded());
      }
    });
    unawaited(stream.run());
  }

  @override
  void dispose() {
    unawaited(_events?.cancel());
    unawaited(_states?.cancel());
    unawaited(_stream?.close());
    _chat.dispose();
    super.dispose();
  }

  Future<void> _send(String body, List<PendingFile> files) async {
    await _chat.send(body, files: files);
  }

  /// "Merge" in the waiting bar: asks once, then approves and merges the task's change set.
  Future<void> _approve(Job job) async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(l10n.approveAndMergeTitle),
        content: Text('#${job.number} ${jobTitle(job)}'),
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
    try {
      await _chat.api.approveAndMerge(
        _chat.workspaceId,
        _chat.projectId,
        job.id,
      );
    } on OrcaException catch (exception) {
      messenger.showSnackBar(
        SnackBar(content: Text(localizedErrorText(l10n, exception))),
      );
    }
  }

  void _openThread(String jobId) {
    unawaited(
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => ThreadScreen(chat: _chat, jobId: jobId),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final main = _chat.timeline(null);
    // Copies of answered or closed questions stay in their thread only (like the web app).
    final messages = main.messages
        .where((message) => !message.isSettledQuestionCopy)
        .toList();
    final error = _chat.error;
    final runningJobs = _chat.jobs.where((job) => job.status.isActive).length;
    // Image preview only on the latest card of a job (like the web app).
    final latestCard = <String, String>{
      for (final message in messages) ?message.jobId: message.id,
    };
    final chatBody = Column(
      children: [
        if (error != null)
          MaterialBanner(
            backgroundColor: colors.danger.background,
            content: Text(
              localizedErrorText(l10n, error),
              style: TextStyle(color: colors.danger.foreground),
            ),
            actions: [
              TextButton(
                onPressed: () => unawaited(_chat.loadOverview()),
                child: Text(l10n.reload),
              ),
            ],
          ),
        Expanded(
          child: main.loading && messages.isEmpty
              ? const Center(child: CircularProgressIndicator())
              : messages.isEmpty
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(32),
                    child: Text(
                      l10n.noMessagesYet,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: colors.mutedForeground),
                    ),
                  ),
                )
              : ImageGallery(
                  images: chatGalleryImages(
                    messages,
                    images: _chat.imageBytes,
                    files: _chat.fileBytes,
                  ),
                  child: ListView.builder(
                    reverse: true,
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    itemCount: messages.length + 1,
                    itemBuilder: (context, index) {
                      if (index == messages.length) {
                        return _OlderButton(
                          hasMore: main.nextCursor != null,
                          loading: main.loadingOlder,
                          onPressed: () => unawaited(_chat.loadOlder(null)),
                        );
                      }
                      final message = messages[messages.length - 1 - index];
                      final jobId = message.jobId;
                      final job = jobId == null ? null : _chat.jobById(jobId);
                      final isWork =
                          job != null &&
                          !job.isSubTask &&
                          job.threadRootMessageId == message.id;
                      return MessageTile(
                        message: message,
                        job: job,
                        onOpenJob: _openThread,
                        onLongPress: _messageMenu(message),
                        imageLoader: _chat.imageBytes,
                        questionActions: _chat.readOnly ? null : _chat,
                        reviewActions: _chat.readOnly ? null : _chat,
                        chainActions: _chat.readOnly ? null : _chat,
                        hintActions: _chat.readOnly ? null : _chat,
                        onOpenKnowledgeEntry: _openHintEntry,
                        fileLoader: _chat.fileBytes,
                        filePreviewLoader: _chat.boardImageBytes,
                        previews:
                            job == null || latestCard[job.id] != message.id
                            ? const []
                            : _chat.threadImages(job.threadRootMessageId),
                        // The work's card (its root here) lists its steps.
                        showWork: isWork,
                        steps: job != null && isWork
                            ? _chat.subTasksOf(job.id)
                            : const [],
                        planBuilder: (planId) => PlanCard(
                          planId: planId,
                          actions: _chat,
                          readOnly: _chat.readOnly,
                          revision: _chat.planRevision,
                        ),
                      );
                    },
                  ),
                ),
        ),
        WaitingBar(
          jobs: _chat.jobs,
          onOpen: _openThread,
          onApprove: _chat.readOnly ? null : (job) => unawaited(_approve(job)),
        ),
        if (_chat.readOnly)
          const ReadOnlyNotice()
        else
          Composer(
            candidates: _chat.candidates,
            contextCandidates: _chat.contextCandidates,
            onFocus: _chat.refreshCandidates,
            onSend: _send,
            onPickFiles: () => pickPhotos(context),
            hintText: l10n.projectMessageHint(widget.project.name),
            status: _chat.live ? l10n.liveConnected : l10n.connecting,
          ),
      ],
    );
    final attention = _chat.jobs
        .where(
          (job) =>
              job.status == JobStatus.waitingForInput ||
              job.waitingForLogin != null ||
              (job.pendingDecision != null && job.closedAt == null),
        )
        .length;
    final chatTitle = _chat.selectedChat?.title ?? l10n.mainChat;
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: InkWell(
          onTap: _tab == 0 && _chat.chats.isNotEmpty
              ? () => unawaited(_pickChat())
              : null,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Text('#', style: TextStyle(color: colors.mutedForeground)),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      widget.project.name,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
              ),
              if (_tab == 0 && _chat.chats.isNotEmpty)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: Text(
                        chatTitle,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12,
                          color: colors.mutedForeground,
                        ),
                      ),
                    ),
                    Icon(
                      Icons.arrow_drop_down,
                      size: 18,
                      color: colors.mutedForeground,
                    ),
                  ],
                ),
            ],
          ),
        ),
        actions: [
          // The knowledge tab has one action more: the name of the project needs the room.
          if (runningJobs > 0 && _tab != 4)
            Padding(
              padding: const EdgeInsets.only(right: 4),
              child: Pill(
                label: l10n.runningTasks(runningJobs),
                tone: Tone.warning,
              ),
            ),
          if (_tab == 4) ...[
            IconButton(
              key: const Key('knowledge-asof'),
              tooltip: l10n.knowledgeAsOfPick,
              icon: const Icon(Icons.history),
              onPressed: () => unawaited(_pickAsOf()),
            ),
            PopupMenuButton<String>(
              key: const Key('knowledge-menu'),
              tooltip: l10n.knowledgeMore,
              onSelected: (choice) => unawaited(
                choice == 'export' ? _exportKnowledge() : _refresh(),
              ),
              itemBuilder: (context) => [
                PopupMenuItem(value: 'refresh', child: Text(l10n.refresh)),
                if (widget.canAdmin)
                  PopupMenuItem(
                    key: const Key('knowledge-export'),
                    value: 'export',
                    child: Text(l10n.knowledgeExport),
                  ),
              ],
            ),
          ] else
            IconButton(
              tooltip: l10n.refresh,
              icon: const Icon(Icons.refresh),
              onPressed: () => unawaited(_refresh()),
            ),
          IconButton(
            key: const Key('project-settings'),
            tooltip: l10n.projectSettings,
            icon: const Icon(Icons.settings_outlined),
            onPressed: () => unawaited(_openSettings()),
          ),
        ],
      ),
      body: IndexedStack(
        index: _tab,
        children: [
          JobLinks(
            has: (number) => _chat.jobByNumber(number) != null,
            open: (number) {
              if (_chat.jobByNumber(number) case final job?) {
                _openThread(job.id);
              }
            },
            child: chatBody,
          ),
          RunsView(jobs: _chat.jobs, onOpen: _openThread),
          if (_visited.contains(2))
            BoardsTab(
              key: ValueKey('board-$_boardKey'),
              chat: _chat,
              workspaceId: widget.workspaceId,
              projectId: widget.project.id,
            )
          else
            const SizedBox.shrink(),
          if (_visited.contains(3))
            FilesView(
              key: ValueKey('files-$_filesKey'),
              load: () =>
                  _chat.api.listFiles(widget.workspaceId, widget.project.id),
              bytes: _chat.fileBytes,
              loadReferences: () => _chat.api.listReferences(
                widget.workspaceId,
                widget.project.id,
              ),
              // Building a ZIP is a POST, which a read-only project (remote work off) refuses.
              zip: _chat.readOnly
                  ? null
                  : (fileIds, folders) => _chat.api.filesArchive(
                      widget.workspaceId,
                      widget.project.id,
                      fileIds: fileIds,
                      folders: folders,
                    ),
              move: _chat.readOnly
                  ? null
                  : (items) => _chat.api.moveFiles(
                      widget.workspaceId,
                      widget.project.id,
                      items,
                    ),
            )
          else
            const SizedBox.shrink(),
          if (_visited.contains(4))
            KnowledgeView(
              repository: _knowledge,
              asOf: _asOf,
              onResetAsOf: () => setState(() => _asOf = null),
              readOnly: _chat.readOnly,
              canAdmin: widget.canAdmin,
              reviewCount: _reviewCount,
              revision: _knowledgeRevision,
              sourcesRevision: _sourcesRevision,
              onChanged: () => unawaited(_loadReviewCount()),
              onOpenChat: () => setState(() => _tab = 0),
            )
          else
            const SizedBox.shrink(),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        height: 64,
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
        onDestinationSelected: (index) => setState(() {
          _tab = index;
          _visited.add(index);
        }),
        destinations: [
          NavigationDestination(
            icon: const Icon(Icons.chat_bubble_outline),
            selectedIcon: const Icon(Icons.chat_bubble),
            label: l10n.tabChat,
          ),
          NavigationDestination(
            icon: Badge(
              isLabelVisible: attention > 0,
              label: Text('$attention'),
              child: const Icon(Icons.timelapse),
            ),
            label: l10n.tabRuns,
          ),
          NavigationDestination(
            icon: const Icon(Icons.dashboard_outlined),
            selectedIcon: const Icon(Icons.dashboard),
            label: l10n.tabBoard,
          ),
          NavigationDestination(
            icon: const Icon(Icons.folder_outlined),
            selectedIcon: const Icon(Icons.folder),
            label: l10n.tabFiles,
          ),
          NavigationDestination(
            icon: Badge(
              isLabelVisible: _reviewCount > 0,
              label: Text('$_reviewCount'),
              child: const Icon(Icons.lightbulb_outline),
            ),
            selectedIcon: const Icon(Icons.lightbulb),
            label: l10n.tabKnowledge,
          ),
        ],
      ),
    );
  }

  /// Lets the person pick the day whose knowledge is shown.
  Future<void> _pickAsOf() async {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final picked = await showDatePicker(
      context: context,
      initialDate:
          DateTime.tryParse(_asOf ?? '') ??
          today.subtract(const Duration(days: 1)),
      firstDate: DateTime(2020),
      lastDate: today,
      helpText: AppLocalizations.of(context).knowledgeAsOfPick,
    );
    if (picked != null && mounted) {
      // Today is not the past: it shows the current knowledge again.
      setState(
        () => _asOf = picked.isBefore(today)
            ? DateFormat('yyyy-MM-dd', 'en').format(picked)
            : null,
      );
    }
  }

  /// Shares the knowledge as an Obsidian vault (ZIP).
  Future<void> _exportKnowledge() async {
    if (_exporting) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final box = context.findRenderObject() as RenderBox?;
    _exporting = true;
    try {
      const name = 'hello-orca-knowledge.zip';
      final data = await _knowledge.exportZip();
      // share_plus writes the bytes to a temporary file for the share sheet.
      await SharePlus.instance.share(
        ShareParams(
          files: [
            XFile.fromData(data, mimeType: 'application/zip', name: name),
          ],
          fileNameOverrides: const [name],
          sharePositionOrigin: box == null
              ? null
              : box.localToGlobal(Offset.zero) & box.size,
        ),
      );
    } on OrcaException catch (error) {
      messenger.showSnackBar(
        SnackBar(content: Text(localizedErrorText(l10n, error))),
      );
    } on Object {
      messenger.showSnackBar(
        SnackBar(content: Text(l10n.knowledgeExportFailed)),
      );
    } finally {
      _exporting = false;
    }
  }

  /// Opens the project settings; leaves the project when it was deleted there.
  Future<void> _openSettings() async {
    final result = await Navigator.of(context).push<ProjectSettingsResult>(
      MaterialPageRoute(
        builder: (_) => ProjectSettingsScreen(
          settings: ProjectSettingsContext(
            api: _chat.api,
            workspaceId: widget.workspaceId,
            project: _project,
            userId: widget.state.user?.id,
            canAdmin: widget.canAdmin,
          ),
          onProjectChanged: (project) {
            _project = project;
            _chat.readOnly = !project.remoteWorkAllowed;
          },
        ),
      ),
    );
    if (result == ProjectSettingsResult.deleted && mounted) {
      Navigator.of(context).pop(true);
    }
  }

  /// Reloads what the open tab shows.
  Future<void> _refresh() async {
    switch (_tab) {
      case 2:
        setState(() => _boardKey++);
      case 3:
        setState(() => _filesKey++);
      case 4:
        setState(() => _knowledgeRevision++);
        await _loadReviewCount();
      default:
        await _chat.refreshLoaded();
    }
  }

  /// Chooses the main chat or a separate chat (created in the web app) for the chat tab.
  Future<void> _pickChat() async {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final current = _chat.chatId;
    final picked = await showModalBottomSheet<({String? id})>(
      context: context,
      isScrollControlled: true,
      builder: (sheetContext) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.7,
          ),
          child: ListView(
            shrinkWrap: true,
            children: [
              ListTile(
                title: Text(
                  l10n.chooseChat,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
              ListTile(
                leading: Icon(current == null ? Icons.check_circle : Icons.tag),
                title: Text(l10n.mainChat),
                onTap: () => Navigator.of(sheetContext).pop((id: null)),
              ),
              for (final chat in _chat.chats)
                ListTile(
                  leading: Icon(
                    current == chat.id
                        ? Icons.check_circle
                        : chat.forked
                        ? Icons.call_split
                        : Icons.chat_bubble_outline,
                  ),
                  title: Text(chat.title, overflow: TextOverflow.ellipsis),
                  subtitle: chat.forked ? Text(l10n.chatForked) : null,
                  onTap: () => Navigator.of(sheetContext).pop((id: chat.id)),
                ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                child: Text(
                  l10n.chatsFromWeb,
                  style: TextStyle(color: colors.mutedForeground, fontSize: 12),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    if (picked != null) {
      await _chat.selectChat(picked.id);
    }
  }
}

class _OlderButton extends StatelessWidget {
  const _OlderButton({
    required this.hasMore,
    required this.loading,
    required this.onPressed,
  });

  final bool hasMore;
  final bool loading;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    if (!hasMore) {
      return const SizedBox(height: 8);
    }
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(8),
        child: loading
            ? const CircularProgressIndicator()
            : TextButton(
                onPressed: onPressed,
                child: Text(AppLocalizations.of(context).loadOlderMessages),
              ),
      ),
    );
  }
}
