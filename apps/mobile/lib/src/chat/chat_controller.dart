import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';

/// Messages of a channel: the main channel (`threadId` null) or a job thread.
class ChatTimeline {
  List<ChatMessage> messages = const <ChatMessage>[];

  /// Cursor for older messages; `null` if there are no more or nothing is loaded yet.
  String? nextCursor;
  bool loaded = false;
  bool loading = false;
  bool loadingOlder = false;
}

/// State of a project chat with live events (FR-MOB-05, FR-MOB-06).
///
/// The REST responses are the source of truth; incoming events are merged into the loaded channels.
/// After a connection drop, [refreshLoaded] reloads the loaded channels so that no gap remains.
class ProjectChatController extends ChangeNotifier implements PlanActions {
  ProjectChatController({
    required this.api,
    required this.workspaceId,
    required this.projectId,
  });

  final OrcaApiClient api;
  final String workspaceId;
  final String projectId;

  final Map<String?, ChatTimeline> _timelines = <String?, ChatTimeline>{};
  final Map<String, Job> _jobs = <String, Job>{};
  final Map<String, Runner> _runners = <String, Runner>{};
  final Map<String, int> _outputSeq = <String, int>{};

  final Map<String, List<ChatAttachment>> _threadImages =
      <String, List<ChatAttachment>>{};
  final Map<String, Future<Uint8List>> _imageBytes =
      <String, Future<Uint8List>>{};

  List<MentionCandidate> _candidates = const <MentionCandidate>[];

  /// Last error while loading; `null` without an error.
  OrcaException? error;

  /// Counter that increases on job and message events; plan cards then reload their state.
  int planRevision = 0;

  /// State of the live connection, for the note below the input field.
  bool live = false;

  /// Suggestions for @mentions.
  List<MentionCandidate> get candidates => _candidates;

  /// All known jobs, newest first.
  List<Job> get jobs {
    final list = _jobs.values.toList()
      ..sort((a, b) => b.number.compareTo(a.number));
    return list;
  }

  Job? jobById(String jobId) => _jobs[jobId];

  /// Images from the job thread with the root [threadId], ascending by time (empty if none).
  List<ChatAttachment> threadImages(String threadId) =>
      _threadImages[threadId] ?? const <ChatAttachment>[];

  /// The bytes of an image; each image is loaded only once. An error is not cached.
  Future<Uint8List> imageBytes(String attachmentId) => _imageBytes.putIfAbsent(
    attachmentId,
    () {
      final future = api.attachmentBytes(workspaceId, projectId, attachmentId);
      unawaited(
        future.then<void>(
          (_) {},
          onError: (Object _) => _imageBytes.remove(attachmentId),
        ),
      );
      return future;
    },
  );

  Runner? runnerById(String runnerId) => _runners[runnerId];

  /// Highest output sequence number reported by an event (0 if none).
  int latestOutputSeq(String jobId) => _outputSeq[jobId] ?? 0;

  /// The channel `threadId` (`null`: main channel). Returns an empty channel if it has not been loaded yet.
  ChatTimeline timeline(String? threadId) =>
      _timelines.putIfAbsent(threadId, ChatTimeline.new);

  /// Loads jobs, runners and mention suggestions as well as the main channel.
  Future<void> loadOverview() async {
    error = null;
    try {
      _replaceJobs(await api.listJobs(workspaceId, projectId));
      _replaceRunners(await api.listRunners(workspaceId, projectId));
      _candidates = await api.mentionCandidates(workspaceId, projectId);
      _replaceThreadImages(await api.threadImages(workspaceId, projectId));
    } on OrcaException catch (exception) {
      error = exception;
    }
    await loadChannel(null);
  }

  /// Loads the newest page of a channel and merges it with already known messages.
  Future<void> loadChannel(String? threadId) async {
    final current = timeline(threadId);
    current.loading = true;
    notifyListeners();
    try {
      final page = await api.listMessages(
        workspaceId,
        projectId,
        threadId: threadId,
      );
      // Set the cursor for older messages only on the first load; refreshes do not change it.
      final firstLoad = !current.loaded;
      _merge(threadId, page.messages);
      if (firstLoad) {
        current.nextCursor = page.nextCursor;
      }
      current.loaded = true;
      error = null;
    } on OrcaException catch (exception) {
      error = exception;
    } finally {
      current.loading = false;
      notifyListeners();
    }
  }

  /// Loads older messages through the cursor.
  Future<void> loadOlder(String? threadId) async {
    final current = timeline(threadId);
    final cursor = current.nextCursor;
    if (cursor == null || current.loadingOlder) {
      return;
    }
    current.loadingOlder = true;
    notifyListeners();
    try {
      final page = await api.listMessages(
        workspaceId,
        projectId,
        threadId: threadId,
        before: cursor,
      );
      _merge(threadId, page.messages);
      current.nextCursor = page.nextCursor;
    } on OrcaException catch (exception) {
      error = exception;
    } finally {
      current.loadingOlder = false;
      notifyListeners();
    }
  }

  /// Sends a message. With [threadId] it replies in the job thread (and answers an open question).
  /// Throws [OrcaException] on errors so that the UI can show them.
  Future<ChatMessage> send(String body, {String? threadId}) async {
    final message = await api.postMessage(
      workspaceId,
      projectId,
      body: body,
      threadId: threadId,
    );
    _merge(threadId, [message]);
    return message;
  }

  /// Handles a live event. Events of other projects are ignored.
  void handleEvent(ProjectServerMessage event) {
    switch (event) {
      case MessageCreatedEvent(projectId: final id, message: final message)
          when id == projectId:
        _addThreadImages(message);
        _mergeIfLoaded(message);
      case MessageUpdatedEvent(projectId: final id, message: final message)
          when id == projectId:
        planRevision++;
        _mergeIfLoaded(message);
      case JobUpdatedEvent(projectId: final id, job: final job)
          when id == projectId:
        _jobs[job.id] = job;
        planRevision++;
        notifyListeners();
      case RunnerUpdatedEvent(projectId: final id, runner: final runner)
          when id == projectId:
        _runners[runner.id] = runner;
        notifyListeners();
      case JobOutputEvent(
            projectId: final id,
            jobId: final jobId,
            seq: final seq,
          )
          when id == projectId:
        if (seq > latestOutputSeq(jobId)) {
          _outputSeq[jobId] = seq;
          notifyListeners();
        }
      default:
        // Connection messages (`subscribed`, `error`) and foreign projects need no action here.
        break;
    }
  }

  @override
  Future<Plan> loadPlan(String planId) =>
      api.getPlan(workspaceId, projectId, planId);

  @override
  Future<Plan> approvePlan(String planId) =>
      api.approvePlan(workspaceId, projectId, planId);

  @override
  Future<Plan> rejectPlan(String planId) =>
      api.rejectPlan(workspaceId, projectId, planId);

  /// Sets the state of the live connection.
  void setLive({required bool connected}) {
    if (live != connected) {
      live = connected;
      notifyListeners();
    }
  }

  /// Reloads all loaded channels and the overview after a connection drop.
  Future<void> refreshLoaded() async {
    await loadOverview();
    for (final threadId in _timelines.keys.toList()) {
      if (_timelines[threadId]?.loaded ?? false) {
        await loadChannel(threadId);
      }
    }
  }

  void _replaceJobs(List<Job> jobs) {
    _jobs
      ..clear()
      ..addEntries(jobs.map((job) => MapEntry(job.id, job)));
    notifyListeners();
  }

  void _replaceThreadImages(List<ThreadImage> images) {
    _threadImages.clear();
    for (final image in images) {
      (_threadImages[image.threadId] ??= <ChatAttachment>[]).add(
        image.attachment,
      );
    }
  }

  void _addThreadImages(ChatMessage message) {
    final threadId = message.threadId;
    if (threadId == null || message.attachments.isEmpty) {
      return;
    }
    final list = _threadImages[threadId] ??= <ChatAttachment>[];
    for (final attachment in message.attachments) {
      if (list.every((known) => known.id != attachment.id)) {
        list.add(attachment);
      }
    }
  }

  void _replaceRunners(List<Runner> runners) {
    _runners
      ..clear()
      ..addEntries(runners.map((runner) => MapEntry(runner.id, runner)));
  }

  void _mergeIfLoaded(ChatMessage message) {
    if (_timelines[message.threadId]?.loaded ?? false) {
      _merge(message.threadId, [message]);
    }
  }

  void _merge(String? threadId, List<ChatMessage> incoming) {
    final current = timeline(threadId);
    final byId = <String, ChatMessage>{
      for (final message in current.messages) message.id: message,
    };
    for (final message in incoming) {
      byId[message.id] = message;
    }
    final merged = byId.values.toList()
      ..sort((a, b) {
        final byTime = a.createdAt.compareTo(b.createdAt);
        return byTime != 0 ? byTime : a.id.compareTo(b.id);
      });
    current.messages = merged;
    notifyListeners();
  }
}
