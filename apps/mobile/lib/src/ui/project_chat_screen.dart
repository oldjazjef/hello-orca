import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/session_cookie.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/realtime/platform_connector.dart';
import 'package:orca_mobile/src/realtime/project_stream.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/photo_picker.dart';
import 'package:orca_mobile/src/ui/plan_card.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/thread_screen.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';

/// Project chat with the main channel, job threads and live updates (FR-MOB-05, FR-MOB-06).
class ProjectChatScreen extends StatefulWidget {
  const ProjectChatScreen({
    required this.state,
    required this.workspaceId,
    required this.project,
    super.key,
  });

  final AppState state;
  final String workspaceId;
  final Project project;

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
  ProjectStream? _stream;
  StreamSubscription<ProjectServerMessage>? _events;
  StreamSubscription<StreamState>? _states;
  bool _wasDisconnected = false;

  @override
  void initState() {
    super.initState();
    _chat.addListener(() {
      if (mounted) {
        setState(() {});
      }
    });
    unawaited(_chat.loadOverview());
    _startStream();
  }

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
      connect: connectLive,
    )..subscribe([widget.project.id]);
    _stream = stream;
    _events = stream.events.listen(_chat.handleEvent);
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
    final messages = main.messages;
    final error = _chat.error;
    final runningJobs = _chat.jobs.where((job) => job.status.isActive).length;
    // Image preview only on the latest card of a job (like the web app).
    final latestCard = <String, String>{
      for (final message in messages) ?message.jobId: message.id,
    };
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(
          children: [
            Text('#', style: TextStyle(color: colors.mutedForeground)),
            const SizedBox(width: 6),
            Flexible(
              child: Text(widget.project.name, overflow: TextOverflow.ellipsis),
            ),
          ],
        ),
        actions: [
          if (runningJobs > 0)
            Padding(
              padding: const EdgeInsets.only(right: 4),
              child: Pill(
                label: l10n.runningTasks(runningJobs),
                tone: Tone.warning,
              ),
            ),
          IconButton(
            tooltip: l10n.refresh,
            icon: const Icon(Icons.refresh),
            onPressed: () => unawaited(_chat.refreshLoaded()),
          ),
        ],
      ),
      body: Column(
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
                : ListView.builder(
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
                      return MessageTile(
                        message: message,
                        job: job,
                        onOpenJob: _openThread,
                        imageLoader: _chat.imageBytes,
                        questionActions: _chat.readOnly ? null : _chat,
                        fileLoader: _chat.fileBytes,
                        previews:
                            job == null || latestCard[job.id] != message.id
                            ? const []
                            : _chat.threadImages(job.threadRootMessageId),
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
          if (_chat.readOnly)
            const ReadOnlyNotice()
          else
            Composer(
              candidates: _chat.candidates,
              onSend: _send,
              onPickFiles: () => pickPhotos(context),
              hintText: l10n.projectMessageHint(widget.project.name),
              status: _chat.live ? l10n.liveConnected : l10n.connecting,
            ),
        ],
      ),
    );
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
