import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/api/session_cookie.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Kennung, ohne die der Server einen Upload ablehnt (`UPLOAD_HEADER`, Schutz vor fremden Formularen).
const String uploadHeader = 'x-orca-upload';

/// Platzhalter für das Session-Cookie im Web-Build: Dort verwaltet der Browser das httpOnly-Cookie selbst.
const String browserManagedSession = 'browser';

/// Ergebnis einer erfolgreichen Anmeldung: der Benutzer und das Session-Cookie, das die App sicher speichert.
class LoginResult {
  const LoginResult({required this.user, required this.sessionCookie});

  final UserProfile user;
  final String sessionCookie;
}

/// HTTP-Client der hello-orca-API für eine Instanz (FR-MOB-02..06, 08).
///
/// Der Server verwendet ein httpOnly-Cookie `orca_session`. Die App liest es aus der Antwort von `/api/auth/login`,
/// hält es im Speicher und sendet es als `Cookie`-Header. Verändernde Anfragen senden immer
/// `Content-Type: application/json`, weil der Server (`JsonOnlyGuard`) sonst mit 415 antwortet.
class OrcaApiClient {
  OrcaApiClient({
    required this.baseUrl,
    required http.Client httpClient,
    this.sessionCookie,
    this.timeout = const Duration(seconds: 20),
  }) : _http = httpClient;

  /// Adresse der Instanz, z. B. `https://orca.example.com`.
  final Uri baseUrl;
  final http.Client _http;
  final Duration timeout;

  /// Wert des Session-Cookies; `null` ohne Anmeldung.
  String? sessionCookie;

  /// Origin der Instanz, z. B. `https://orca.example.com`. Der Server prüft ihn beim WebSocket-Aufbau.
  String get origin => baseUrl.origin;

  /// Adresse des Live-Streams (`wss://…/api/projects/stream` bzw. `ws://…`).
  Uri get streamUri =>
      endpoint('/projects/stream')
          .replace(scheme: baseUrl.scheme == 'https' ? 'wss' : 'ws');

  /// Vollständige URL eines Endpunkts unterhalb von `/api`. Ein Pfad der Instanz (z. B. `/orca`) bleibt erhalten.
  Uri endpoint(String path, [Map<String, String>? query]) {
    final prefix = baseUrl.path.endsWith('/')
        ? baseUrl.path.substring(0, baseUrl.path.length - 1)
        : baseUrl.path;
    return baseUrl.replace(
      path: '$prefix/api$path',
      queryParameters: query == null || query.isEmpty ? null : query,
    );
  }

  // ------------------------------------------------------------------ Auth

  /// `POST /api/auth/login`. Speichert das Session-Cookie aus der Antwort im Client.
  Future<LoginResult> login({
    required String email,
    required String password,
  }) async {
    final response = await _send(
      'POST',
      '/auth/login',
      body: LoginRequest(email: email, password: password).toJson(),
    );
    // Im Browser (Web-Build) liest kein Skript `Set-Cookie`: Das Cookie hält der Browser selbst und sendet es
    // bei Anfragen an dieselbe Adresse mit. Die App merkt sich dann nur, dass sie angemeldet ist.
    final cookie =
        parseSessionCookie(response.setCookie) ??
        (kIsWeb ? browserManagedSession : null);
    if (cookie == null) {
      throw ApiFormatException.shape('Session-Cookie fehlt');
    }
    sessionCookie = cookie;
    return LoginResult(
      user: UserProfile.fromJson(response.json),
      sessionCookie: cookie,
    );
  }

  /// `GET /api/auth/me`: der angemeldete Benutzer (401 ohne gültige Session).
  Future<UserProfile> me() async =>
      UserProfile.fromJson((await _send('GET', '/auth/me')).json);

  /// `POST /api/auth/logout`. Verwirft das Cookie auch dann, wenn der Server nicht antwortet.
  Future<void> logout() async {
    try {
      await _send('POST', '/auth/logout');
    } finally {
      sessionCookie = null;
    }
  }

  // ------------------------------------------------------------------ Workspaces und Projekte (FR-MOB-03/04)

  /// `GET /api/workspaces`.
  Future<List<WorkspaceSummary>> listWorkspaces() async =>
      WorkspaceListResponse.fromJson((await _send('GET', '/workspaces')).json)
          .workspaces;

  /// `GET /api/workspaces/:id/projects`, ohne archivierte Projekte.
  Future<List<Project>> listProjects(String workspaceId) async {
    final response = ProjectListResponse.fromJson(
      (await _send('GET', '/workspaces/$workspaceId/projects')).json,
    );
    return response.projects.where((project) => !project.isArchived).toList();
  }

  // ------------------------------------------------------------------ Chat (FR-MOB-05)

  /// `GET .../messages`: Hauptkanal (`threadId` null) oder ein Job-Thread. `before` ist der Cursor für ältere Nachrichten.
  Future<ChatMessageListResponse> listMessages(
    String workspaceId,
    String projectId, {
    String? threadId,
    String? before,
    int limit = 50,
  }) async {
    final query = <String, String>{'limit': '$limit'};
    if (threadId != null) {
      query['threadId'] = threadId;
    }
    if (before != null) {
      query['before'] = before;
    }
    final json = (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/messages',
      query: query,
    )).json;
    return ChatMessageListResponse.fromJson(json);
  }

  /// `POST .../messages`. Mit `threadId` antwortet die Nachricht im Thread (beantwortet auch eine offene Frage).
  Future<ChatMessage> postMessage(
    String workspaceId,
    String projectId, {
    required String body,
    String? threadId,
    List<String> fileIds = const <String>[],
  }) async {
    final json = (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/messages',
      body: PostMessageRequest(
        body: body,
        threadId: threadId,
        fileIds: fileIds,
      ).toJson(),
    )).json;
    return ChatMessage.fromJson(json);
  }

  /// `POST .../questions/:questionId/answer`: beantwortet eine Frage mit einer Option und/oder freiem Text; die Antwort
  /// gilt im Hauptchat und im Thread.
  Future<ChatMessage> answerQuestion(
    String workspaceId,
    String projectId,
    String questionId, {
    int? choice,
    String text = '',
  }) async {
    final json = (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/questions/$questionId/answer',
      body: <String, Object?>{'choice': choice, 'text': text},
    )).json;
    return ChatMessage.fromJson(json);
  }

  /// `PUT .../chat-uploads?name=…`: legt eine Datei für den Chat in der Ablage ab; die ID geht mit der Nachricht mit.
  Future<UploadedFile> uploadChatFile(
    String workspaceId,
    String projectId, {
    required String name,
    required Uint8List bytes,
  }) async {
    final response = await _sendRaw(
      'PUT',
      '/workspaces/$workspaceId/projects/$projectId/chat-uploads',
      query: {'name': name},
      bytes: bytes,
    );
    return UploadedFile.fromJson(decodeJsonText(response.body));
  }

  /// `GET .../files/:fileId/content`: die Bytes einer Datei aus der Ablage (z. B. ein angehängtes Foto).
  Future<Uint8List> fileBytes(
    String workspaceId,
    String projectId,
    String fileId,
  ) async => (await _sendRaw(
    'GET',
    '/workspaces/$workspaceId/projects/$projectId/files/$fileId/content',
  )).bodyBytes;

  /// `GET .../thread-images`: Bilder aus Job-Threads (die neuesten, aufsteigend nach Zeit).
  Future<List<ThreadImage>> threadImages(
    String workspaceId,
    String projectId,
  ) async {
    final json = (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/thread-images',
    )).json;
    return ThreadImageListResponse.fromJson(json).images;
  }

  /// `GET .../attachments/:id`: die Bytes eines Bildes. Die Antwort ist kein JSON; der Typ steht im Anhang.
  Future<Uint8List> attachmentBytes(
    String workspaceId,
    String projectId,
    String attachmentId,
  ) async => (await _sendRaw(
    'GET',
    '/workspaces/$workspaceId/projects/$projectId/attachments/$attachmentId',
  )).bodyBytes;

  /// `GET .../mention-candidates`: Vorschläge für die @mention-Vervollständigung.
  Future<List<MentionCandidate>> mentionCandidates(
    String workspaceId,
    String projectId,
  ) async {
    final json = (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/mention-candidates',
    )).json;
    return MentionCandidateListResponse.fromJson(json).candidates;
  }

  // ------------------------------------------------------------------ Jobs und Runner (FR-MOB-06)

  /// `GET .../jobs`: die neuesten Jobs des Projekts.
  Future<List<Job>> listJobs(String workspaceId, String projectId) async =>
      JobListResponse.fromJson(
        (await _send(
          'GET',
          '/workspaces/$workspaceId/projects/$projectId/jobs',
        )).json,
      ).jobs;

  /// `GET .../jobs/:jobId`: Job mit Repositories und Change Set.
  Future<JobDetail> getJob(
    String workspaceId,
    String projectId,
    String jobId,
  ) async => JobDetail.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/jobs/$jobId',
    )).json,
  );

  /// `GET .../jobs/:jobId/output?afterSeq=`: eine Seite der Ausgabe.
  Future<JobOutputPage> jobOutput(
    String workspaceId,
    String projectId,
    String jobId, {
    int afterSeq = 0,
    int limit = 100,
  }) async {
    final json = (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/jobs/$jobId/output',
      query: {'afterSeq': '$afterSeq', 'limit': '$limit'},
    )).json;
    return JobOutputPage.fromJson(json);
  }

  /// `GET .../runners`.
  Future<List<Runner>> listRunners(
    String workspaceId,
    String projectId,
  ) async => RunnerListResponse.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/runners',
    )).json,
  ).runners;

  // ------------------------------------------------------------------ Freigaben (FR-MOB-08)

  /// `GET .../plans/:planId`.
  Future<Plan> getPlan(
    String workspaceId,
    String projectId,
    String planId,
  ) async => Plan.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/plans/$planId',
    )).json,
  );

  /// `POST .../plans/:planId/approve`.
  Future<Plan> approvePlan(
    String workspaceId,
    String projectId,
    String planId,
  ) async => Plan.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/plans/$planId/approve',
    )).json,
  );

  /// `POST .../plans/:planId/reject`.
  Future<Plan> rejectPlan(
    String workspaceId,
    String projectId,
    String planId,
  ) async => Plan.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/plans/$planId/reject',
    )).json,
  );

  /// `POST .../jobs/:jobId/change-set/approve-and-merge` ("Freigeben und mergen").
  Future<ChangeSet> approveAndMerge(
    String workspaceId,
    String projectId,
    String jobId,
  ) async => ChangeSet.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/jobs/$jobId/change-set/approve-and-merge',
    )).json,
  );

  // ------------------------------------------------------------------ Transport

  Future<_Response> _send(
    String method,
    String path, {
    Map<String, String>? query,
    Object? body,
  }) async {
    final response = await _sendRaw(method, path, query: query, body: body);
    return _Response(
      json: response.body.isEmpty ? null : decodeJsonText(response.body),
      setCookie: response.headers['set-cookie'],
    );
  }

  /// Sendet eine Anfrage und liefert die erfolgreiche Antwort unverändert; Fehler werden zu [OrcaException].
  Future<http.Response> _sendRaw(
    String method,
    String path, {
    Map<String, String>? query,
    Object? body,
    Uint8List? bytes,
  }) async {
    final headers = <String, String>{'accept': 'application/json, image/*'};
    final cookie = sessionCookie;
    if (cookie != null && cookie != browserManagedSession) {
      headers['cookie'] = sessionCookieHeader(cookie);
    }
    final request = http.Request(method, endpoint(path, query));
    if (bytes != null) {
      // Hochladen in die Ablage: rohe Bytes; der Server nimmt sie nur mit diesem Typ und der Upload-Kennung an.
      headers['content-type'] = 'application/octet-stream';
      headers[uploadHeader] = '1';
      request.bodyBytes = bytes;
    } else if (method != 'GET') {
      // JsonOnlyGuard des Servers verlangt diesen Typ bei allen verändernden Methoden, auch ohne Body.
      headers['content-type'] = 'application/json';
      request.body = jsonEncode(body ?? const <String, Object?>{});
    }
    request.headers.addAll(headers);

    final http.Response response;
    try {
      final streamed = await _http.send(request).timeout(timeout);
      response = await http.Response.fromStream(streamed).timeout(timeout);
    } on TimeoutException {
      throw const ApiNetworkException(
        'Die Instanz antwortet nicht. Bitte die Verbindung prüfen.',
      );
    } on http.ClientException {
      throw const ApiNetworkException(
        'Die Instanz ist nicht erreichbar. Bitte die Adresse und das Netz prüfen.',
      );
    }

    final status = response.statusCode;
    if (status >= 200 && status < 300) {
      return response;
    }
    throw _httpError(status, response.body);
  }

  ApiHttpException _httpError(int status, String body) {
    final message =
        _errorMessage(body) ?? 'Die Anfrage ist fehlgeschlagen (HTTP $status).';
    return status == 401
        ? ApiUnauthorizedException(message)
        : ApiHttpException(status, message);
  }

  /// Die Meldung aus einer Nest-Fehlerantwort (`{"message": "…"}` oder eine Liste); sonst `null`.
  String? _errorMessage(String body) {
    final Object? json = _tryDecode(body);
    return switch (json) {
      {'message': String message} when message.isNotEmpty => message,
      {'message': [String first, ...]} when first.isNotEmpty => first,
      _ => null,
    };
  }

  Object? _tryDecode(String body) {
    try {
      return decodeJsonText(body);
    } on ApiFormatException {
      return null;
    }
  }
}

class _Response {
  const _Response({required this.json, required this.setCookie});

  final Object? json;
  final String? setCookie;
}
