import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/chats.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/review.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/chat/review_actions.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';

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
class ProjectChatController extends ChangeNotifier
    implements
        PlanActions,
        QuestionActions,
        ReviewActions,
        ChainActions,
        KnowledgeHintActions {
  ProjectChatController({
    required this.api,
    required this.workspaceId,
    required this.projectId,
    bool readOnly = false,
    // The public name is the getter and setter below, so no initializing formal.
    // ignore: prefer_initializing_formals
  }) : _readOnly = readOnly;

  final OrcaApiClient api;
  final String workspaceId;
  final String projectId;

  /// Remote work is turned off for the project: no input, no approvals, no answers (the server enforces it too).
  bool get readOnly => _readOnly;
  bool _readOnly;

  /// Remote work was turned off in the settings: the chat becomes read-only at once.
  set readOnly(bool value) {
    if (value != _readOnly) {
      _readOnly = value;
      notifyListeners();
    }
  }

  final Map<String?, ChatTimeline> _timelines = <String?, ChatTimeline>{};
  final Map<String, Job> _jobs = <String, Job>{};
  final Map<String, Runner> _runners = <String, Runner>{};
  final Map<String, int> _outputSeq = <String, int>{};

  final Map<String, List<ChatAttachment>> _threadImages =
      <String, List<ChatAttachment>>{};
  final Map<String, Future<Uint8List>> _imageBytes =
      <String, Future<Uint8List>>{};

  List<MentionCandidate> _candidates = const <MentionCandidate>[];
  List<ContextMentionCandidate> _contextCandidates =
      const <ContextMentionCandidate>[];
  List<ProjectChat> _chats = const <ProjectChat>[];
  String? _chatId;

  /// Newest version reported live per board (key `''` for servers with a single board).
  final Map<String, int> _boardVersions = <String, int>{};
  int _boardsRevision = 0;

  /// Last error while loading; `null` without an error.
  OrcaException? error;

  /// Counter that increases on job and message events; plan cards then reload their state.
  int planRevision = 0;

  /// State of the live connection, for the note below the input field.
  bool live = false;

  /// Suggestions for @mentions.
  List<MentionCandidate> get candidates => _candidates;

  /// References, boards, files and jobs for `@ref:`, `@board:`, `@file:`, `@job:` (empty with older servers).
  List<ContextMentionCandidate> get contextCandidates => _contextCandidates;

  /// Separate chats besides the main chat (created in the web app), most recently active first.
  List<ProjectChat> get chats => _chats;

  /// The chat shown in the main channel: `null` = main chat, otherwise a separate chat.
  String? get chatId => _chatId;

  /// The selected separate chat; `null` for the main chat or if it no longer exists.
  ProjectChat? get selectedChat =>
      _chats.where((chat) => chat.id == _chatId).firstOrNull;

  /// Newest version of a board reported live (0 if none); the board view fetches the changes.
  int boardVersionOf(String boardId) =>
      _boardVersions[boardId] ?? _boardVersions[''] ?? 0;

  /// Increases when boards were created, renamed or deleted; the board tab reloads the list.
  int get boardsRevision => _boardsRevision;

  /// All known jobs, newest first.
  List<Job> get jobs {
    final list = _jobs.values.toList()
      ..sort((a, b) => b.number.compareTo(a.number));
    return list;
  }

  Job? jobById(String jobId) => _jobs[jobId];

  /// The job with this number (its newest attempt), if known.
  Job? jobByNumber(int number) {
    Job? found;
    for (final job in _jobs.values) {
      if (job.number == number &&
          (found == null || job.attempt > found.attempt)) {
        found = job;
      }
    }
    return found;
  }

  /// Steps of the work [workJobId]: its sub-tasks (newest attempt of each), oldest first.
  List<Job> subTasksOf(String workJobId) {
    final byNumber = <int, Job>{};
    for (final job in _jobs.values) {
      if (job.workJobId != workJobId) {
        continue;
      }
      final known = byNumber[job.number];
      if (known == null || job.attempt > known.attempt) {
        byNumber[job.number] = job;
      }
    }
    return byNumber.values.toList()
      ..sort((a, b) => a.number.compareTo(b.number));
  }

  /// Images from the job thread with the root [threadId], ascending by time (empty if none).
  List<ChatAttachment> threadImages(String threadId) =>
      _threadImages[threadId] ?? const <ChatAttachment>[];

  /// The bytes of an image; each image is loaded only once. An error is not cached.
  Future<Uint8List> imageBytes(String attachmentId) =>
      _attachment(attachmentId, null);

  /// A smaller preview of an image in a message (the full image opens on tap).
  Future<Uint8List> imageThumbnail(String attachmentId) =>
      _attachment(attachmentId, 640);

  /// A small preview of an image on a card in the main chat.
  Future<Uint8List> imagePreview(String attachmentId) =>
      _attachment(attachmentId, 160);

  Future<Uint8List> _attachment(String attachmentId, int? width) {
    final key = width == null ? attachmentId : '$attachmentId@$width';
    return _imageBytes.putIfAbsent(key, () {
      final future = api.attachmentBytes(
        workspaceId,
        projectId,
        attachmentId,
        width: width,
      );
      unawaited(
        future.then<void>(
          (_) {},
          onError: (Object _) => _imageBytes.remove(key),
        ),
      );
      return future;
    });
  }

  /// The bytes of a file in Files (image in a message), likewise loaded only once.
  Future<Uint8List> fileBytes(String fileId) =>
      _imageBytes.putIfAbsent('file:$fileId', () {
        final future = api.fileBytes(workspaceId, projectId, fileId);
        unawaited(
          future.then<void>(
            (_) {},
            onError: (Object _) => _imageBytes.remove('file:$fileId'),
          ),
        );
        return future;
      });

  /// Largest preview kept in memory; bigger previews and originals (deep zoom) are held only by the image showing them.
  static const int _cachedPreviewMax = 1024;
  static const int _maxParallelPreviews = 4;
  int _runningPreviews = 0;
  final List<Completer<void>> _waitingPreviews = <Completer<void>>[];

  /// An image from Files (board, review card) [width] pixels wide (`null` = the original): loaded at most [_maxParallelPreviews] at a time,
  /// small previews only once per image and width.
  Future<Uint8List> boardImageBytes(String fileId, int? width) {
    if (width == null || width > _cachedPreviewMax) {
      return _loadPreview(fileId, width);
    }
    final key = 'board:$fileId:$width';
    return _imageBytes.putIfAbsent(key, () {
      final future = _loadPreview(fileId, width);
      unawaited(
        future.then<void>(
          (_) {},
          onError: (Object _) => _imageBytes.remove(key),
        ),
      );
      return future;
    });
  }

  Future<Uint8List> _loadPreview(String fileId, int? width) async {
    if (_runningPreviews >= _maxParallelPreviews) {
      final turn = Completer<void>();
      _waitingPreviews.add(turn);
      await turn.future;
    } else {
      _runningPreviews++;
    }
    try {
      return await api.fileBytes(workspaceId, projectId, fileId, width: width);
    } finally {
      if (_waitingPreviews.isEmpty) {
        _runningPreviews--;
      } else {
        // Newest first: the board only asks for images in view, so the latest requests are the ones on screen.
        _waitingPreviews.removeLast().complete();
      }
    }
  }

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
    await loadContextCandidates();
    await loadChats();
    await loadChannel(null);
  }

  /// Reloads the suggestions, e.g. when the composer gets focus (references, boards and jobs change often).
  Future<void> refreshCandidates() async {
    try {
      _candidates = await api.mentionCandidates(workspaceId, projectId);
    } on OrcaException {
      // Keep the last suggestions; a mention can still be typed by hand.
    }
    await loadContextCandidates();
  }

  /// Loads the suggestions for `@ref:`, `@board:`, `@file:`, `@job:`. Older servers without them leave the list empty.
  Future<void> loadContextCandidates() async {
    try {
      _contextCandidates = await api.contextMentionCandidates(
        workspaceId,
        projectId,
      );
      notifyListeners();
    } on OrcaException {
      // Optional: writing works without the suggestions.
    }
  }

  /// Loads the separate chats. Older servers without separate chats leave the list empty.
  Future<void> loadChats() async {
    try {
      _chats = await api.listChats(workspaceId, projectId);
      notifyListeners();
    } on OrcaException {
      // The chat list is optional: the main chat keeps working without it.
    }
  }

  /// Shows another chat in the main channel (`null` = main chat) and loads its messages.
  Future<void> selectChat(String? chatId) async {
    if (chatId == _chatId) {
      return;
    }
    _chatId = chatId;
    _timelines.remove(null);
    notifyListeners();
    await loadChannel(null);
  }

  /// Loads the newest page of a channel and merges it with already known messages.
  Future<void> loadChannel(String? threadId) async {
    final current = timeline(threadId);
    current.loading = true;
    notifyListeners();
    try {
      final chatId = _chatId;
      final page = await api.listMessages(
        workspaceId,
        projectId,
        threadId: threadId,
        chatId: threadId == null ? chatId : null,
      );
      if (threadId == null && chatId != _chatId) {
        // Another chat was chosen meanwhile; its own load fills the channel.
        return;
      }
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
        chatId: threadId == null ? _chatId : null,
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
  /// It uploads attached [files] to the project's Files beforehand.
  Future<ChatMessage> send(
    String body, {
    String? threadId,
    List<PendingFile> files = const <PendingFile>[],
  }) async {
    final fileIds = <String>[];
    for (final file in files) {
      final uploaded = await api.uploadChatFile(
        workspaceId,
        projectId,
        name: file.name,
        bytes: file.bytes,
      );
      fileIds.add(uploaded.id);
    }
    final message = await api.postMessage(
      workspaceId,
      projectId,
      body: body,
      threadId: threadId,
      chatId: threadId == null ? _chatId : null,
      fileIds: fileIds,
    );
    // A reply to a sub-task's root lands in its work's thread: merge it where the server put it.
    _merge(message.threadId, [message]);
    return message;
  }

  /// Handles a live event. Events of other projects are ignored.
  void handleEvent(ProjectServerMessage event) {
    switch (event) {
      case MessageCreatedEvent(projectId: final id, message: final message)
          when id == projectId:
        _addThreadImages(message);
        _updateLatestReply(message);
        // The main channel shows one chat: messages of the other chats do not belong there.
        if (message.threadId == null && message.chatId != _chatId) {
          break;
        }
        _mergeIfLoaded(message);
      case MessageUpdatedEvent(projectId: final id, message: final message)
          when id == projectId:
        planRevision++;
        // Inherited messages of a fork carry their origin's chat: update them only if they are shown.
        if (message.threadId == null &&
            message.chatId != _chatId &&
            timeline(null).messages.every((known) => known.id != message.id)) {
          notifyListeners();
          break;
        }
        _mergeIfLoaded(message);
      case BoardChangedEvent(
            projectId: final id,
            version: final version,
            boardId: final boardId,
          )
          when id == projectId:
        final key = boardId ?? '';
        if (version > (_boardVersions[key] ?? 0)) {
          _boardVersions[key] = version;
          notifyListeners();
        }
      case BoardsChangedEvent(projectId: final id) when id == projectId:
        _boardsRevision++;
        notifyListeners();
      case ChatsChangedEvent(projectId: final id) when id == projectId:
        unawaited(loadChats());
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

  @override
  Future<void> answerQuestion(
    String questionId, {
    int? choice,
    String text = '',
  }) async {
    await api.answerQuestion(
      workspaceId,
      projectId,
      questionId,
      choice: choice,
      text: text,
    );
  }

  final Map<String, ReviewDraft> _reviewDrafts = <String, ReviewDraft>{};

  @override
  ReviewDraft reviewDraft(String questionId, int images) =>
      _reviewDrafts.putIfAbsent(questionId, () => ReviewDraft(images));

  @override
  Future<void> answerReview(
    String questionId, {
    required List<ReviewVerdict> verdicts,
    String comment = '',
  }) => api.answerReview(
    workspaceId,
    projectId,
    questionId,
    verdicts: verdicts,
    comment: comment,
  );

  @override
  Future<void> addReferenceImage(String slug, String fileId) =>
      api.addReferenceImage(workspaceId, projectId, slug, fileId);

  @override
  Future<KnowledgeHint> answerHint(String hintId, KnowledgeHintChoice choice) =>
      api.answerKnowledgeHint(workspaceId, projectId, hintId, choice);

  @override
  Future<void> decideChain(String jobId, {required bool proceed}) async {
    final job = await api.decideChain(
      workspaceId,
      projectId,
      jobId,
      proceed: proceed,
    );
    _jobs[job.id] = job;
    notifyListeners();
  }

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

  /// Like `withLatestReply` in the web app: a new agent message in a job's thread (without plan and question) becomes its
  /// newest reply so that the card in the main channel shows it immediately.
  void _updateLatestReply(ChatMessage message) {
    final jobId = message.jobId;
    final job = jobId == null ? null : _jobs[jobId];
    if (job == null ||
        message.kind != ChatMessageKind.agent ||
        message.threadId != job.workThreadId ||
        message.planId != null ||
        message.question != null) {
      return;
    }
    final current = job.latestReply;
    if (current != null && current.createdAt.isAfter(message.createdAt)) {
      return;
    }
    _jobs[job.id] = job.withLatestReply(
      JobReply(
        messageId: message.id,
        body: message.body,
        createdAt: message.createdAt,
      ),
    );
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
    // A message moved into another thread (the coordinator continues an earlier work there) leaves its old place.
    for (final entry in _timelines.entries) {
      if (entry.key != message.threadId &&
          entry.value.messages.any((known) => known.id == message.id)) {
        entry.value.messages = entry.value.messages
            .where((known) => known.id != message.id)
            .toList();
        notifyListeners();
      }
    }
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
