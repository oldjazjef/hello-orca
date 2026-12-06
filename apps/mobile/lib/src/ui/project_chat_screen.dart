import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/session_cookie.dart';
import 'package:orca_mobile/src/chat/chat_controller.dart';
import 'package:orca_mobile/src/realtime/platform_connector.dart';
import 'package:orca_mobile/src/realtime/project_stream.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/ui/message_tile.dart';
import 'package:orca_mobile/src/ui/plan_dialog.dart';
import 'package:orca_mobile/src/ui/thread_screen.dart';

/// Projekt-Chat mit Hauptkanal, Job-Threads und Live-Updates (FR-MOB-05, FR-MOB-06).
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
      // Native Clients senden Cookie und Origin selbst; der Server prüft den Origin gegen die Instanz.
      headers: {'cookie': sessionCookieHeader(cookie), 'origin': api.origin},
      connect: connectLive,
    )..subscribe([widget.project.id]);
    _stream = stream;
    _events = stream.events.listen(_chat.handleEvent);
    _states = stream.states.listen((state) {
      if (state == StreamState.reconnecting) {
        _wasDisconnected = true;
      } else if (state == StreamState.connected && _wasDisconnected) {
        // Nach einem Abbruch fehlen Ereignisse: geladene Kanäle vollständig nachladen.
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

  Future<void> _send(String body) async {
    await _chat.send(body);
  }

  void _openThread(String jobId) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => ThreadScreen(chat: _chat, jobId: jobId),
      ),
    );
  }

  void _openPlan(String planId) {
    showPlanDialog(context, chat: _chat, planId: planId);
  }

  @override
  Widget build(BuildContext context) {
    final main = _chat.timeline(null);
    final messages = main.messages;
    final error = _chat.error;
    final runningJobs = _chat.jobs.where((job) => job.status.isActive).length;
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.project.name),
        actions: [
          if (runningJobs > 0)
            Padding(
              padding: const EdgeInsets.only(right: 12),
              child: Chip(
                avatar: const Icon(Icons.bolt, size: 18),
                label: Text('$runningJobs aktiv'),
              ),
            ),
          IconButton(
            tooltip: 'Aktualisieren',
            icon: const Icon(Icons.refresh),
            onPressed: () => unawaited(_chat.refreshLoaded()),
          ),
        ],
      ),
      body: Column(
        children: [
          if (error != null)
            MaterialBanner(
              content: Text(error),
              actions: [
                TextButton(
                  onPressed: () => unawaited(_chat.loadOverview()),
                  child: const Text('Erneut laden'),
                ),
              ],
            ),
          Expanded(
            child: main.loading && messages.isEmpty
                ? const Center(child: CircularProgressIndicator())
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
                      return MessageTile(
                        message: message,
                        onOpenJob: _openThread,
                        onOpenPlan: _openPlan,
                      );
                    },
                  ),
          ),
          Composer(candidates: _chat.candidates, onSend: _send),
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
                child: const Text('Ältere Nachrichten laden'),
              ),
      ),
    );
  }
}
