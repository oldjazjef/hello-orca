import 'package:flutter/foundation.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';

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
class ProjectChatController extends ChangeNotifier {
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

  List<MentionCandidate> _candidates = const <MentionCandidate>[];

  /// Letzte Fehlermeldung beim Laden der Übersicht; `null` ohne Fehler.
  String? error;

  /// Vorschläge für @mentions.
  List<MentionCandidate> get candidates => _candidates;

  /// Alle bekannten Jobs, neueste zuerst.
  List<Job> get jobs {
    final list = _jobs.values.toList()
      ..sort((a, b) => b.number.compareTo(a.number));
    return list;
  }

  Job? jobById(String jobId) => _jobs[jobId];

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

  /// Verarbeitet ein Live-Ereignis. Ereignisse anderer Projekte werden ignoriert.
  void handleEvent(ProjectServerMessage event) {
    switch (event) {
      case MessageCreatedEvent(projectId: final id, message: final message)
          when id == projectId:
        _mergeIfLoaded(message);
      case MessageUpdatedEvent(projectId: final id, message: final message)
          when id == projectId:
        _mergeIfLoaded(message);
      case JobUpdatedEvent(projectId: final id, job: final job)
          when id == projectId:
        _jobs[job.id] = job;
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

  /// Lädt alle geladenen Kanäle und die Übersicht neu, nach einem Verbindungsabbruch.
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
