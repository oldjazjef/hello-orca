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
import 'package:orca_mobile/src/chat/pending_file.dart';

/// Nachrichten eines Kanals: der Hauptkanal (`threadId` null) oder ein Job-Thread.
class ChatTimeline {
  List<ChatMessage> messages = const <ChatMessage>[];

  /// Cursor für ältere Nachrichten; `null`, wenn es keine mehr gibt oder noch nichts geladen ist.
  String? nextCursor;
  bool loaded = false;
  bool loading = false;
  bool loadingOlder = false;
}

/// Zustand eines Projekt-Chats mit Live-Ereignissen (FR-MOB-05, FR-MOB-06).
///
/// Die REST-Antworten sind die Quelle der Wahrheit; eingehende Ereignisse werden in die geladenen Kanäle eingefügt.
/// Nach einem Verbindungsabbruch lädt [refreshLoaded] die geladenen Kanäle neu, damit keine Lücke bleibt.
class ProjectChatController extends ChangeNotifier
    implements PlanActions, QuestionActions {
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

  /// Letzte Fehlermeldung beim Laden der Übersicht; `null` ohne Fehler.
  String? error;

  /// Zähler, der bei Job- und Nachrichten-Ereignissen steigt; Plan-Karten laden dann ihren Stand neu.
  int planRevision = 0;

  /// Stand der Live-Verbindung, für den Hinweis unter dem Eingabefeld.
  bool live = false;

  /// Vorschläge für @mentions.
  List<MentionCandidate> get candidates => _candidates;

  /// Alle bekannten Jobs, neueste zuerst.
  List<Job> get jobs {
    final list = _jobs.values.toList()
      ..sort((a, b) => b.number.compareTo(a.number));
    return list;
  }

  Job? jobById(String jobId) => _jobs[jobId];

  /// Bilder aus dem Job-Thread mit der Wurzel [threadId], aufsteigend nach Zeit (leer, wenn keine).
  List<ChatAttachment> threadImages(String threadId) =>
      _threadImages[threadId] ?? const <ChatAttachment>[];

  /// Die Bytes eines Bildes; jedes Bild wird nur einmal geladen. Ein Fehler wird nicht zwischengespeichert.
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

  /// Die Bytes einer Datei der Ablage (Bild in einer Nachricht), ebenfalls nur einmal geladen.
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

  Runner? runnerById(String runnerId) => _runners[runnerId];

  /// Höchste Sequenznummer der Ausgabe, die ein Ereignis gemeldet hat (0, wenn keine).
  int latestOutputSeq(String jobId) => _outputSeq[jobId] ?? 0;

  /// Der Kanal `threadId` (`null`: Hauptkanal). Liefert einen leeren Kanal, wenn er noch nicht geladen wurde.
  ChatTimeline timeline(String? threadId) =>
      _timelines.putIfAbsent(threadId, ChatTimeline.new);

  /// Lädt Jobs, Runner und Mention-Vorschläge sowie den Hauptkanal.
  Future<void> loadOverview() async {
    error = null;
    try {
      _replaceJobs(await api.listJobs(workspaceId, projectId));
      _replaceRunners(await api.listRunners(workspaceId, projectId));
      _candidates = await api.mentionCandidates(workspaceId, projectId);
      _replaceThreadImages(await api.threadImages(workspaceId, projectId));
    } on OrcaException catch (exception) {
      error = exception.message;
    }
    await loadChannel(null);
  }

  /// Lädt die neueste Seite eines Kanals und führt sie mit bereits bekannten Nachrichten zusammen.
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
      // Den Cursor für ältere Nachrichten nur beim ersten Laden setzen; Aktualisierungen ändern ihn nicht.
      final firstLoad = !current.loaded;
      _merge(threadId, page.messages);
      if (firstLoad) {
        current.nextCursor = page.nextCursor;
      }
      current.loaded = true;
      error = null;
    } on OrcaException catch (exception) {
      error = exception.message;
    } finally {
      current.loading = false;
      notifyListeners();
    }
  }

  /// Lädt ältere Nachrichten über den Cursor.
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
      error = exception.message;
    } finally {
      current.loadingOlder = false;
      notifyListeners();
    }
  }

  /// Sendet eine Nachricht. Mit [threadId] antwortet sie im Job-Thread (und beantwortet eine offene Frage).
  /// Wirft [OrcaException] bei Fehlern, damit die Oberfläche sie anzeigen kann.
  /// Angehängte [files] lädt sie vorher in die Ablage des Projekts hoch.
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
      fileIds: fileIds,
    );
    _merge(threadId, [message]);
    return message;
  }

  /// Verarbeitet ein Live-Ereignis. Ereignisse anderer Projekte werden ignoriert.
  void handleEvent(ProjectServerMessage event) {
    switch (event) {
      case MessageCreatedEvent(projectId: final id, message: final message)
          when id == projectId:
        _addThreadImages(message);
        _updateLatestReply(message);
        // Neue Nachrichten eigener Chats (Webapp) gehören nicht in den Hauptkanal der App.
        if (message.threadId == null && message.chatId != null) {
          break;
        }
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
        // Verbindungsmeldungen (`subscribed`, `error`) und fremde Projekte brauchen hier keine Aktion.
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

  /// Setzt den Stand der Live-Verbindung.
  void setLive({required bool connected}) {
    if (live != connected) {
      live = connected;
      notifyListeners();
    }
  }

  /// Lädt alle geladenen Kanäle und die Übersicht neu, nach einem Verbindungsabbruch.
  Future<void> refreshLoaded() async {
    await loadOverview();
    for (final threadId in _timelines.keys.toList()) {
      if (_timelines[threadId]?.loaded ?? false) {
        await loadChannel(threadId);
      }
    }
  }

  /// Wie `withLatestReply` der Webapp: Eine neue Agent-Nachricht im Thread eines Jobs (ohne Plan und Frage) wird seine
  /// neueste Antwort, damit die Karte im Hauptkanal sie sofort zeigt.
  void _updateLatestReply(ChatMessage message) {
    final jobId = message.jobId;
    final job = jobId == null ? null : _jobs[jobId];
    if (job == null ||
        message.kind != ChatMessageKind.agent ||
        message.threadId != job.threadRootMessageId ||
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
