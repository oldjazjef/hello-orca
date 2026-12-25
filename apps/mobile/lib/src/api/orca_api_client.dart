import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/chats.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/access_tokens.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/knowledge_health.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/models/references.dart';
import 'package:orca_mobile/src/api/models/review.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/api/models/settings.dart';
import 'package:orca_mobile/src/api/session_cookie.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Marker without which the server rejects an upload (`UPLOAD_HEADER`, protection against foreign forms).
const String uploadHeader = 'x-orca-upload';

/// Placeholder for the session cookie in the web build: there the browser manages the httpOnly cookie itself.
const String browserManagedSession = 'browser';

/// Result of a successful sign-in: the user and the session cookie that the app stores securely.
class LoginResult {
  const LoginResult({required this.user, required this.sessionCookie});

  final UserProfile user;
  final String sessionCookie;
}

/// HTTP client of the hello-orca API for one instance (FR-MOB-02..06, 08).
///
/// The server uses an httpOnly cookie `orca_session`. The app reads it from the response of `/api/auth/login`,
/// keeps it in memory and sends it as a `Cookie` header. Mutating requests always send
/// `Content-Type: application/json`, because otherwise the server (`JsonOnlyGuard`) answers with 415.
class OrcaApiClient {
  OrcaApiClient({
    required this.baseUrl,
    required http.Client httpClient,
    this.sessionCookie,
    this.timeout = const Duration(seconds: 20),
  }) : _http = httpClient;

  /// Address of the instance, e.g. `https://orca.example.com`.
  final Uri baseUrl;
  final http.Client _http;
  final Duration timeout;

  /// Value of the session cookie; `null` when not signed in.
  String? sessionCookie;

  /// Origin of the instance, e.g. `https://orca.example.com`. The server checks it when the WebSocket is opened.
  String get origin => baseUrl.origin;

  /// Address of the live stream (`wss://…/api/projects/stream` or `ws://…`).
  Uri get streamUri =>
      endpoint('/projects/stream')
          .replace(scheme: baseUrl.scheme == 'https' ? 'wss' : 'ws');

  /// Full URL of an endpoint below `/api`. A path of the instance (e.g. `/orca`) is preserved.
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

  /// `POST /api/auth/login`. Stores the session cookie from the response in the client.
  Future<LoginResult> login({
    required String email,
    required String password,
  }) async {
    final response = await _send(
      'POST',
      '/auth/login',
      body: LoginRequest(email: email, password: password).toJson(),
    );
    // In the browser (web build) no script reads `Set-Cookie`: the browser keeps the cookie itself and sends it
    // with requests to the same address. The app then only remembers that it is signed in.
    final cookie =
        parseSessionCookie(response.setCookie) ??
        (kIsWeb ? browserManagedSession : null);
    if (cookie == null) {
      throw ApiFormatException.shape('session cookie missing');
    }
    sessionCookie = cookie;
    return LoginResult(
      user: UserProfile.fromJson(response.json),
      sessionCookie: cookie,
    );
  }

  /// `GET /api/auth/me`: the signed-in user (401 without a valid session).
  Future<UserProfile> me() async =>
      UserProfile.fromJson((await _send('GET', '/auth/me')).json);

  /// `POST /api/auth/logout`. Discards the cookie even if the server does not answer.
  Future<void> logout() async {
    try {
      await _send('POST', '/auth/logout');
    } finally {
      sessionCookie = null;
    }
  }

  // ------------------------------------------------------------------ Workspaces and projects (FR-MOB-03/04)

  /// `GET /api/workspaces`.
  Future<List<WorkspaceSummary>> listWorkspaces() async =>
      WorkspaceListResponse.fromJson((await _send('GET', '/workspaces')).json)
          .workspaces;

  /// `GET /api/workspaces/:id/projects`, without archived projects.
  Future<List<Project>> listProjects(String workspaceId) async {
    final response = ProjectListResponse.fromJson(
      (await _send('GET', '/workspaces/$workspaceId/projects')).json,
    );
    return response.projects.where((project) => !project.isArchived).toList();
  }

  /// `GET /api/workspaces/:id/chat-activity`: chats where work is going on or a human is asked.
  Future<List<ChatActivity>> chatActivity(String workspaceId) async =>
      parseChatActivity(
        (await _send('GET', '/workspaces/$workspaceId/chat-activity')).json,
      );

  // ------------------------------------------------------------------ Chat (FR-MOB-05)

  /// `GET .../messages`: main channel (`threadId` null) or a job thread. `before` is the cursor for older messages.
  /// [chatId] selects a separate chat instead of the main chat (only without `threadId`).
  Future<ChatMessageListResponse> listMessages(
    String workspaceId,
    String projectId, {
    String? threadId,
    String? chatId,
    String? before,
    int limit = 50,
  }) async {
    final query = <String, String>{'limit': '$limit'};
    if (threadId != null) {
      query['threadId'] = threadId;
    } else if (chatId != null) {
      query['chatId'] = chatId;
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

  /// `POST .../messages`. With `threadId` the message replies in the thread (also answers an open question).
  Future<ChatMessage> postMessage(
    String workspaceId,
    String projectId, {
    required String body,
    String? threadId,
    String? chatId,
    List<String> fileIds = const <String>[],
  }) async {
    final json = (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/messages',
      body: PostMessageRequest(
        body: body,
        threadId: threadId,
        chatId: chatId,
        fileIds: fileIds,
      ).toJson(),
    )).json;
    return ChatMessage.fromJson(json);
  }

  /// `POST .../questions/:questionId/answer`: answers a question with an option and/or free text; the answer
  /// applies in the main chat and in the thread.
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

  /// `POST .../questions/:questionId/review`: one verdict per image and an optional overall comment.
  Future<ChatMessage> answerReview(
    String workspaceId,
    String projectId,
    String questionId, {
    required List<ReviewVerdict> verdicts,
    String comment = '',
  }) async {
    final json = (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/questions/$questionId/review',
      body: <String, Object?>{
        'verdicts': [for (final verdict in verdicts) verdict.toJson()],
        'comment': comment,
      },
    )).json;
    return ChatMessage.fromJson(json);
  }

  /// `PUT .../chat-uploads?name=…`: stores a file for the chat in Files; the ID goes along with the message.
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

  /// `GET .../files/:fileId/content`: the bytes of a file from Files (e.g. an attached photo).
  /// With [width] the server delivers a PNG preview of an image at most that wide (much smaller than the original).
  Future<Uint8List> fileBytes(
    String workspaceId,
    String projectId,
    String fileId, {
    int? width,
  }) async => (await _sendRaw(
    'GET',
    '/workspaces/$workspaceId/projects/$projectId/files/$fileId/content',
    query: width == null ? null : {'w': '$width'},
  )).bodyBytes;

  /// `GET .../thread-images`: images from job threads (the newest, ascending by time).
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

  /// `GET .../attachments/:id`: the bytes of an image. The response is not JSON; the type is given in the attachment.
  /// With [width] the server returns a smaller PNG preview (or the original if it cannot make one).
  Future<Uint8List> attachmentBytes(
    String workspaceId,
    String projectId,
    String attachmentId, {
    int? width,
  }) async => (await _sendRaw(
    'GET',
    '/workspaces/$workspaceId/projects/$projectId/attachments/$attachmentId',
    query: width == null ? null : {'width': '$width'},
  )).bodyBytes;

  /// `GET .../mention-candidates`: suggestions for @mention completion.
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

  /// `GET .../context-mention-candidates`: references, boards, files and jobs for
  /// `@ref:`, `@board:`, `@file:`, `@job:` (older servers send no files).
  Future<List<ContextMentionCandidate>> contextMentionCandidates(
    String workspaceId,
    String projectId,
  ) async {
    final json = (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/context-mention-candidates',
      query: const {'files': 'true'},
    )).json;
    return ContextMentionCandidateListResponse.fromJson(json).candidates;
  }

  /// `GET .../chats`: the separate chats besides the main chat, most recently active first (without archived ones).
  Future<List<ProjectChat>> listChats(
    String workspaceId,
    String projectId,
  ) async => ProjectChatListResponse.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/chats',
    )).json,
  ).chats;

  // ------------------------------------------------------------------ Files and board

  /// `GET .../files`: all files in the project's Files (at most 1000).
  Future<ProjectFileListResponse> listFiles(
    String workspaceId,
    String projectId,
  ) async => ProjectFileListResponse.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/files',
    )).json,
  );

  /// `GET .../boards`: the project's boards, oldest first.
  Future<List<BoardSummary>> listBoards(
    String workspaceId,
    String projectId,
  ) async => boardListFromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/boards',
    )).json,
  );

  /// `POST .../boards`: a new, empty board.
  Future<BoardSummary> createBoard(
    String workspaceId,
    String projectId,
    String name,
  ) async => BoardSummary.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/boards',
      body: {'name': name},
    )).json,
  );

  /// `PATCH .../boards/:boardId`: renames a board.
  Future<BoardSummary> renameBoard(
    String workspaceId,
    String projectId,
    String boardId,
    String name,
  ) async => BoardSummary.fromJson(
    (await _send(
      'PATCH',
      '/workspaces/$workspaceId/projects/$projectId/boards/$boardId',
      body: {'name': name},
    )).json,
  );

  /// `DELETE .../boards/:boardId`: deletes a board with everything on it.
  Future<void> deleteBoard(
    String workspaceId,
    String projectId,
    String boardId,
  ) async {
    await _send(
      'DELETE',
      '/workspaces/$workspaceId/projects/$projectId/boards/$boardId',
      body: const <String, Object?>{},
    );
  }

  /// `GET .../boards/:boardId`: a whole board.
  Future<BoardSnapshot> getBoard(
    String workspaceId,
    String projectId,
    String boardId,
  ) async => BoardSnapshot.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/boards/$boardId',
    )).json,
  );

  /// `GET .../boards/:boardId/changes?since=`: what changed on the board since [since].
  Future<BoardChanges> boardChanges(
    String workspaceId,
    String projectId,
    String boardId,
    int since,
  ) async => BoardChanges.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/boards/$boardId/changes',
      query: {'since': '$since'},
    )).json,
  );

  /// `POST .../boards/:boardId/ops`: applies operations together (all or none).
  Future<BoardChanges> boardOps(
    String workspaceId,
    String projectId,
    String boardId,
    List<BoardOp> ops,
  ) async => BoardChanges.fromOpsJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/boards/$boardId/ops',
      body: {
        'ops': [for (final op in ops) op.toJson()],
      },
    )).json,
  );

  /// `PUT .../files/content?path=…`: stores a file at [path] in Files (an existing path is replaced).
  Future<UploadedFile> uploadFile(
    String workspaceId,
    String projectId, {
    required String path,
    required Uint8List bytes,
  }) async {
    final response = await _sendRaw(
      'PUT',
      '/workspaces/$workspaceId/projects/$projectId/files/content',
      query: {'path': path},
      bytes: bytes,
    );
    return UploadedFile.fromJson(decodeJsonText(response.body));
  }

  // ------------------------------------------------------------------ Jobs and runners (FR-MOB-06)

  /// `GET .../jobs`: the newest jobs of the project.
  Future<List<Job>> listJobs(String workspaceId, String projectId) async =>
      JobListResponse.fromJson(
        (await _send(
          'GET',
          '/workspaces/$workspaceId/projects/$projectId/jobs',
        )).json,
      ).jobs;

  /// `GET .../jobs/:jobId`: job with repositories and change set.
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

  /// `GET .../jobs/:jobId/output?afterSeq=`: a page of the output.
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

  // ------------------------------------------------------------------ Projects and settings (like the web app)

  String _project(String workspaceId, String projectId) =>
      '/workspaces/$workspaceId/projects/$projectId';

  /// `POST /api/workspaces/:id/projects`: a new project (every member may create one).
  Future<Project> createProject(
    String workspaceId, {
    required String name,
    required String description,
  }) async => Project.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects',
      body: {'name': name.trim(), 'description': description.trim()},
    )).json,
  );

  /// The repositories of a project (from `GET .../projects/:projectId`).
  Future<List<Repository>> listRepositories(
    String workspaceId,
    String projectId,
  ) async => repositoriesOfProjectDetail(
    (await _send('GET', _project(workspaceId, projectId))).json,
  );

  /// `POST .../repositories` (owners and admins).
  Future<Repository> addRepository(
    String workspaceId,
    String projectId, {
    required String url,
    required String alias,
    required String defaultBranch,
  }) async => Repository.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/repositories',
      body: {
        'url': url.trim(),
        'alias': alias.trim(),
        'defaultBranch': defaultBranch.trim().isEmpty
            ? 'main'
            : defaultBranch.trim(),
      },
    )).json,
  );

  /// `DELETE .../repositories/:repositoryId` (owners and admins).
  Future<void> removeRepository(
    String workspaceId,
    String projectId,
    String repositoryId,
  ) async {
    await _send(
      'DELETE',
      '${_project(workspaceId, projectId)}/repositories/$repositoryId',
    );
  }

  /// `PATCH .../projects/:projectId`: name and description (owners and admins).
  Future<Project> updateProject(
    String workspaceId,
    String projectId, {
    required String name,
    required String description,
  }) async => Project.fromJson(
    (await _send(
      'PATCH',
      _project(workspaceId, projectId),
      body: {'name': name.trim(), 'description': description.trim()},
    )).json,
  );

  /// `PUT .../remote-work` (owners and admins).
  Future<Project> setRemoteWork(
    String workspaceId,
    String projectId, {
    required bool allowed,
  }) async => Project.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/remote-work',
      body: {'allowed': allowed},
    )).json,
  );

  /// `DELETE .../projects/:projectId` with the project name as confirmation (owners and admins).
  Future<void> deleteProject(
    String workspaceId,
    String projectId, {
    required String confirmName,
  }) async {
    await _send(
      'DELETE',
      _project(workspaceId, projectId),
      body: {'confirmName': confirmName.trim()},
    );
  }

  /// `GET .../teams`: the project's teams with their agents.
  Future<List<Team>> listProjectTeams(
    String workspaceId,
    String projectId,
  ) async => teamsFromJson(
    (await _send('GET', '${_project(workspaceId, projectId)}/teams')).json,
    'teams',
  );

  /// `POST .../teams`: copies a template into the project; [handle] replaces the template's handle.
  Future<Team> addTeamFromTemplate(
    String workspaceId,
    String projectId, {
    required String templateId,
    String? handle,
  }) async => Team.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/teams',
      body: {'templateId': templateId, 'handle': ?handle},
    )).json,
  );

  /// `PUT .../teams/:teamId` with the whole team (`TeamInput`).
  Future<Team> updateProjectTeam(
    String workspaceId,
    String projectId,
    String teamId,
    Map<String, Object?> team,
  ) async => Team.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/teams/$teamId',
      body: team,
    )).json,
  );

  /// `DELETE .../teams/:teamId`.
  Future<void> deleteProjectTeam(
    String workspaceId,
    String projectId,
    String teamId,
  ) async {
    await _send('DELETE', '${_project(workspaceId, projectId)}/teams/$teamId');
  }

  /// `GET /api/workspaces/:id/team-templates`.
  Future<List<Team>> listTeamTemplates(String workspaceId) async =>
      teamsFromJson(
        (await _send('GET', '/workspaces/$workspaceId/team-templates')).json,
        'templates',
      );

  /// `POST /api/workspaces/:id/team-templates` (owners and admins).
  Future<Team> createTeamTemplate(
    String workspaceId,
    Map<String, Object?> team,
  ) async => Team.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/team-templates',
      body: team,
    )).json,
  );

  /// `PUT /api/workspaces/:id/team-templates/:templateId` (owners and admins).
  Future<Team> updateTeamTemplate(
    String workspaceId,
    String templateId,
    Map<String, Object?> team,
  ) async => Team.fromJson(
    (await _send(
      'PUT',
      '/workspaces/$workspaceId/team-templates/$templateId',
      body: team,
    )).json,
  );

  /// `DELETE /api/workspaces/:id/team-templates/:templateId` (owners and admins).
  Future<void> deleteTeamTemplate(String workspaceId, String templateId) async {
    await _send(
      'DELETE',
      '/workspaces/$workspaceId/team-templates/$templateId',
    );
  }

  /// `GET /api/workspaces/:id/model-providers`, without secrets.
  Future<List<ModelProviderSummary>> listModelProviders(
    String workspaceId,
  ) async => switch ((await _send(
    'GET',
    '/workspaces/$workspaceId/model-providers',
  )).json) {
    {'providers': List<Object?> providers} =>
      providers.map(ModelProviderSummary.fromJson).toList(),
    _ => throw ApiFormatException.shape('ModelProviderListResponse'),
  };

  /// `GET /api/workspaces/:id/hosts`.
  Future<List<HostSummary>> listHosts(String workspaceId) async =>
      switch ((await _send('GET', '/workspaces/$workspaceId/hosts')).json) {
        {'hosts': List<Object?> hosts} =>
          hosts.map(HostSummary.fromJson).toList(),
        _ => throw ApiFormatException.shape('HostListResponse'),
      };

  /// `POST .../runners`: starts a runner of the project on an own host.
  Future<Runner> startRunner(
    String workspaceId,
    String projectId,
    String hostId,
  ) async => Runner.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/runners',
      body: {'hostId': hostId},
    )).json,
  );

  /// `PATCH .../runners/:runnerId`: who may use the runner.
  Future<Runner> updateRunnerPolicy(
    String workspaceId,
    String projectId,
    String runnerId,
    RunnerPolicy policy,
  ) async => Runner.fromJson(
    (await _send(
      'PATCH',
      '${_project(workspaceId, projectId)}/runners/$runnerId',
      body: {'policy': policy.wire},
    )).json,
  );

  /// `POST .../runners/:runnerId/stop`.
  Future<Runner> stopRunner(
    String workspaceId,
    String projectId,
    String runnerId,
  ) async => Runner.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/runners/$runnerId/stop',
    )).json,
  );

  /// `GET .../merge-settings`.
  Future<MergeSettings> getMergeSettings(
    String workspaceId,
    String projectId,
  ) async => MergeSettings.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/merge-settings',
    )).json,
  );

  /// `PUT .../merge-settings` (owners and admins).
  Future<MergeSettings> updateMergeSettings(
    String workspaceId,
    String projectId,
    MergeSettings settings,
  ) async => MergeSettings.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/merge-settings',
      body: settings.toJson(),
    )).json,
  );

  // ------------------------------------------------------------------ Knowledge ("Wissen")

  /// `GET .../knowledge`: entries the project sees, with full-text search [query], filters and paging.
  Future<KnowledgeListResponse> listKnowledge(
    String workspaceId,
    String projectId, {
    String query = '',
    KnowledgeKind? kind,
    KnowledgeStatus? status,
    KnowledgeScopeFilter scope = KnowledgeScopeFilter.all,
    int limit = 30,
    int offset = 0,
    String? asOf,
  }) async => KnowledgeListResponse.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge',
      query: {
        if (query.trim().isNotEmpty) 'q': query.trim(),
        'kind': ?kind?.wire,
        'status': ?status?.wire,
        'scope': scope.wire,
        'limit': '$limit',
        'offset': '$offset',
        'asOf': ?asOf,
      },
    )).json,
  );

  /// `GET .../knowledge/:id`: an entry with sources, relations and history.
  Future<KnowledgeEntryDetail> getKnowledge(
    String workspaceId,
    String projectId,
    String entryId, {
    String? asOf,
  }) async => KnowledgeEntryDetail.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/$entryId',
      query: {'asOf': ?asOf},
    )).json,
  );

  /// `POST .../knowledge/:id/approve` (reviewers).
  Future<void> approveKnowledge(
    String workspaceId,
    String projectId,
    String entryId,
  ) async {
    await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/$entryId/approve',
    );
  }

  /// `POST .../knowledge/:id/reject` with a reason (reviewers).
  Future<void> rejectKnowledge(
    String workspaceId,
    String projectId,
    String entryId, {
    required String reason,
  }) async {
    await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/$entryId/reject',
      body: {'reason': reason.trim()},
    );
  }

  /// `POST .../knowledge/bulk-approve` (reviewers).
  Future<BulkApproveResult> bulkApproveKnowledge(
    String workspaceId,
    String projectId,
    List<String> ids,
  ) async => BulkApproveResult.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/bulk-approve',
      body: {'ids': ids},
    )).json,
  );

  /// `POST .../knowledge/from-message`: saves a chat message as a knowledge entry (proposed unless trusted).
  Future<KnowledgeEntry> knowledgeFromMessage(
    String workspaceId,
    String projectId, {
    required String messageId,
    required KnowledgeKind kind,
    String? title,
  }) async => KnowledgeEntry.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/from-message',
      body: {
        'messageId': messageId,
        'kind': kind.wire,
        if (title != null && title.trim().isNotEmpty) 'title': title.trim(),
      },
    )).json,
  );

  /// `GET .../knowledge/review-count`: proposed entries that wait for a review.
  Future<int> knowledgeReviewCount(
    String workspaceId,
    String projectId,
  ) async => switch ((await _send(
    'GET',
    '${_project(workspaceId, projectId)}/knowledge/review-count',
  )).json) {
    {'count': int count} => count,
    _ => throw ApiFormatException.shape('KnowledgeReviewCountResponse'),
  };

  /// `GET .../knowledge/settings`.
  Future<KnowledgeSettings> getKnowledgeSettings(
    String workspaceId,
    String projectId,
  ) async => KnowledgeSettings.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/settings',
    )).json,
  );

  /// `PUT .../knowledge/settings` (owners and admins).
  Future<KnowledgeSettings> updateKnowledgeSettings(
    String workspaceId,
    String projectId,
    KnowledgeSettings settings,
  ) async => KnowledgeSettings.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/knowledge/settings',
      body: settings.toJson(),
    )).json,
  );

  /// `PUT .../knowledge/settings` with only `suppressedEntryIds: []`: suggestions that were turned off with "Never for
  /// this project" may appear again (owners and admins).
  Future<KnowledgeSettings> resetSuppressedKnowledge(
    String workspaceId,
    String projectId,
  ) async => KnowledgeSettings.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/knowledge/settings',
      body: {'suppressedEntryIds': const <String>[]},
    )).json,
  );

  /// `GET .../knowledge/graph`: nodes, relations and metrics (density, gaps, contradictions, stale entries, bridges).
  Future<KnowledgeGraph> getKnowledgeGraph(
    String workspaceId,
    String projectId, {
    int? staleDays,
    String? asOf,
  }) async => KnowledgeGraph.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/graph',
      query: {'staleDays': ?staleDays?.toString(), 'asOf': ?asOf},
    )).json,
  );

  /// `GET .../knowledge/coverage`: the requirements, each open, implemented or tested.
  Future<KnowledgeCoverage> getKnowledgeCoverage(
    String workspaceId,
    String projectId,
  ) async => KnowledgeCoverage.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/coverage',
    )).json,
  );

  /// `GET .../knowledge/:id/trace`: requirement, decisions, plans, jobs, pull requests and tests around an entry.
  Future<KnowledgeTrace> getKnowledgeTrace(
    String workspaceId,
    String projectId,
    String entryId,
  ) async => KnowledgeTrace.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/$entryId/trace',
    )).json,
  );

  /// `GET .../knowledge/starter-suggestions`: entries of other bases that fit the project.
  Future<List<KnowledgeStarterSuggestion>> knowledgeStarterSuggestions(
    String workspaceId,
    String projectId,
  ) async => switch ((await _send(
    'GET',
    '${_project(workspaceId, projectId)}/knowledge/starter-suggestions',
  )).json) {
    {'suggestions': List<Object?> suggestions} =>
      suggestions.map(KnowledgeStarterSuggestion.fromJson).toList(),
    _ => throw ApiFormatException.shape('KnowledgeStarterSuggestionsResponse'),
  };

  /// `POST .../knowledge/starter`: copies the chosen entries into the project as approved entries (owners and admins).
  Future<KnowledgeStarterResult> applyKnowledgeStarter(
    String workspaceId,
    String projectId,
    List<String> entryIds,
  ) async => KnowledgeStarterResult.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/starter',
      body: {'entryIds': entryIds},
    )).json,
  );

  /// `POST .../knowledge/briefing`: starts the job that explains the project from its knowledge.
  Future<KnowledgeBriefingJob> startKnowledgeBriefing(
    String workspaceId,
    String projectId,
  ) async => KnowledgeBriefingJob.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/briefing',
    )).json,
  );

  /// `POST .../knowledge/hints/:hintId/answer`: "Yes, apply", "No" or "Never for this project"; the server answers 409
  /// if the card was answered already.
  Future<KnowledgeHint> answerKnowledgeHint(
    String workspaceId,
    String projectId,
    String hintId,
    KnowledgeHintChoice choice,
  ) async => KnowledgeHint.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/hints/$hintId/answer',
      body: {'choice': choice.wire},
    )).json,
  );

  /// `POST .../knowledge/from-board-element`: saves a note of a board as a knowledge entry (proposed unless trusted).
  Future<KnowledgeEntry> knowledgeFromBoardElement(
    String workspaceId,
    String projectId, {
    required String boardId,
    required String elementId,
    required KnowledgeKind kind,
    String? title,
  }) async => KnowledgeEntry.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/from-board-element',
      body: {
        'boardId': boardId,
        'elementId': elementId,
        'kind': kind.wire,
        if (title != null && title.trim().isNotEmpty) 'title': title.trim(),
      },
    )).json,
  );

  /// `GET .../knowledge/sources`: the sources (connectors) of the project with status, counters and last sync.
  Future<List<ConnectorSource>> listKnowledgeSources(
    String workspaceId,
    String projectId,
  ) async => connectorSourcesFromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/sources',
    )).json,
  );

  /// `POST .../knowledge/sources/:id/sync` (owners and admins): starts a sync; the server answers 202.
  Future<void> syncKnowledgeSource(
    String workspaceId,
    String projectId,
    String sourceId,
  ) async {
    await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/sources/$sourceId/sync',
    );
  }

  /// `GET .../knowledge/sources/:id/runs`: the sync runs of a source, newest first.
  Future<List<KnowledgeSyncRun>> listKnowledgeSourceRuns(
    String workspaceId,
    String projectId,
    String sourceId,
  ) async => syncRunsFromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/sources/$sourceId/runs',
    )).json,
  );

  /// `GET .../knowledge/documents`: stored documents, optionally of one source and with full-text search [query].
  Future<KnowledgeDocumentListResponse> listKnowledgeDocuments(
    String workspaceId,
    String projectId, {
    String? sourceId,
    String query = '',
    int limit = 30,
    int offset = 0,
  }) async => KnowledgeDocumentListResponse.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/documents',
      query: {
        'sourceId': ?sourceId,
        if (query.trim().isNotEmpty) 'q': query.trim(),
        'limit': '$limit',
        'offset': '$offset',
      },
    )).json,
  );

  /// `GET .../knowledge/documents/:id`: a document with its text.
  Future<KnowledgeDocumentDetail> getKnowledgeDocument(
    String workspaceId,
    String projectId,
    String documentId,
  ) async => KnowledgeDocumentDetail.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/documents/$documentId',
    )).json,
  );

  /// `GET .../knowledge/maintenance`.
  Future<KnowledgeMaintenance> getKnowledgeMaintenance(
    String workspaceId,
    String projectId,
  ) async => KnowledgeMaintenance.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/maintenance',
    )).json,
  );

  /// `PUT .../knowledge/maintenance` (owners and admins): switches the maintenance on or off and sets the interval.
  Future<KnowledgeMaintenance> updateKnowledgeMaintenance(
    String workspaceId,
    String projectId, {
    bool? enabled,
    int? intervalDays,
  }) async => KnowledgeMaintenance.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/knowledge/maintenance',
      body: {'enabled': ?enabled, 'intervalDays': ?intervalDays},
    )).json,
  );

  /// `POST .../knowledge/maintenance/run` (owners and admins): checks the entries now.
  Future<KnowledgeMaintenanceRun> runKnowledgeMaintenance(
    String workspaceId,
    String projectId,
  ) async => KnowledgeMaintenanceRun.fromJson(
    (await _send(
      'POST',
      '${_project(workspaceId, projectId)}/knowledge/maintenance/run',
    )).json,
  );

  /// `GET .../coordinator`.
  Future<CoordinatorSettings> getCoordinatorSettings(
    String workspaceId,
    String projectId,
  ) async => CoordinatorSettings.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/coordinator',
    )).json,
  );

  /// `PUT .../coordinator` (owners and admins).
  Future<CoordinatorSettings> updateCoordinatorSettings(
    String workspaceId,
    String projectId, {
    required bool planApprovalRequired,
    required int maxParallelJobs,
    required String prompt,
    required String model,
    String? effort,
    required String? providerId,
  }) async => CoordinatorSettings.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/coordinator',
      body: {
        'planApprovalRequired': planApprovalRequired,
        'maxParallelJobs': maxParallelJobs,
        'prompt': prompt.trim(),
        'model': model.trim().isEmpty ? null : model.trim(),
        'effort': effort,
        'providerId': providerId,
      },
    )).json,
  );

  /// `GET .../files/quota`.
  Future<FilesQuota> getFilesQuota(
    String workspaceId,
    String projectId,
  ) async => FilesQuota.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/files/quota',
    )).json,
  );

  /// `PUT .../files/quota`: [quotaBytes] `null` = the instance default (owners and admins).
  Future<FilesQuota> setFilesQuota(
    String workspaceId,
    String projectId,
    int? quotaBytes,
  ) async => FilesQuota.fromJson(
    (await _send(
      'PUT',
      '${_project(workspaceId, projectId)}/files/quota',
      body: {'quotaBytes': quotaBytes},
    )).json,
  );

  // ------------------------------------------------------------------ Approvals (FR-MOB-08)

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

  /// `POST .../jobs/:jobId/change-set/approve-and-merge` ("Approve and merge").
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

  /// `POST .../jobs/:jobId/chain`: loop protection. [proceed] gives the held chain its limits once more,
  /// otherwise the chain's waiting jobs are cancelled. Returns the updated job.
  Future<Job> decideChain(
    String workspaceId,
    String projectId,
    String jobId, {
    required bool proceed,
  }) async => Job.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/jobs/$jobId/chain',
      body: {'action': proceed ? 'continue' : 'stop'},
    )).json,
  );

  /// `GET .../references`: the project's references (style guides, characters …) with sheet and images.
  Future<List<ProjectReference>> listReferences(
    String workspaceId,
    String projectId,
  ) async => ProjectReferenceListResponse.fromJson(
    (await _send(
      'GET',
      '/workspaces/$workspaceId/projects/$projectId/references',
    )).json,
  ).references;

  /// `POST .../references/:slug/images`: copies an image from Files into the reference.
  Future<ProjectReference> addReferenceImage(
    String workspaceId,
    String projectId,
    String slug,
    String fileId,
  ) async => ProjectReference.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/references/$slug/images',
      body: {'fileId': fileId},
    )).json,
  );

  /// `POST .../files/move`: renames or moves files and folders, all or none; references follow.
  Future<MoveFilesResponse> moveFiles(
    String workspaceId,
    String projectId,
    List<MoveItem> items,
  ) async => MoveFilesResponse.fromJson(
    (await _send(
      'POST',
      '/workspaces/$workspaceId/projects/$projectId/files/move',
      body: {
        'items': [for (final item in items) item.toJson()],
      },
    )).json,
  );

  /// `POST .../files/archive`: a ZIP of the selected files and folders (folder paths without trailing slash).
  Future<Uint8List> filesArchive(
    String workspaceId,
    String projectId, {
    required List<String> fileIds,
    required List<String> folders,
  }) async => (await _sendRaw(
    'POST',
    '/workspaces/$workspaceId/projects/$projectId/files/archive',
    body: {'fileIds': fileIds, 'folders': folders},
  )).bodyBytes;

  /// `GET .../knowledge/health`: score, parts and history of the project's own base.
  Future<KnowledgeHealth> getKnowledgeHealth(
    String workspaceId,
    String projectId,
  ) async => KnowledgeHealth.fromJson(
    (await _send(
      'GET',
      '${_project(workspaceId, projectId)}/knowledge/health',
    )).json,
  );

  /// `GET .../knowledge/export.zip` (owners and admins): the knowledge as an Obsidian vault.
  Future<Uint8List> exportKnowledge(
    String workspaceId,
    String projectId, {
    bool includeProposed = true,
  }) async => (await _sendRaw(
    'GET',
    '${_project(workspaceId, projectId)}/knowledge/export.zip',
    query: {'includeProposed': '$includeProposed'},
  )).bodyBytes;

  // ------------------------------------------------------------------ Access tokens

  /// `GET /api/access-tokens`: the person's tokens, the projects to choose from and the MCP address.
  Future<AccessTokenList> listAccessTokens() async =>
      AccessTokenList.fromJson((await _send('GET', '/access-tokens')).json);

  /// `POST /api/access-tokens`; the response is the only time the token is readable.
  Future<CreatedAccessToken> createAccessToken({
    required String name,
    required AccessTokenScope scope,
    required bool allProjects,
    List<String> projectIds = const <String>[],
    required int? expiresInDays,
  }) async => CreatedAccessToken.fromJson(
    (await _send(
      'POST',
      '/access-tokens',
      body: {
        'name': name,
        'scope': scope.wire,
        'allProjects': allProjects,
        'projectIds': allProjects ? const <String>[] : projectIds,
        'expiresInDays': expiresInDays,
      },
    )).json,
  );

  /// `DELETE /api/access-tokens/:tokenId`: revokes the token.
  Future<void> revokeAccessToken(String tokenId) async {
    await _send('DELETE', '/access-tokens/$tokenId');
  }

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

  /// Sends a request and returns the successful response unchanged; errors become [OrcaException].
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
      // Upload to Files: raw bytes; the server accepts them only with this type and the upload marker.
      headers['content-type'] = 'application/octet-stream';
      headers[uploadHeader] = '1';
      request.bodyBytes = bytes;
    } else if (method != 'GET') {
      // The server's JsonOnlyGuard requires this type for all mutating methods, even without a body.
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
        'The server is not responding. Please check the connection.',
        code: OrcaErrorCode.timeout,
      );
    } on http.ClientException {
      throw const ApiNetworkException(
        'The server is not reachable. Please check the address and the network.',
        code: OrcaErrorCode.unreachable,
      );
    }

    final status = response.statusCode;
    if (status >= 200 && status < 300) {
      return response;
    }
    throw _httpError(status, response.body);
  }

  ApiHttpException _httpError(int status, String body) {
    if (_errorCode(body) == 'remote_work_disabled') {
      return ApiHttpException(
        status,
        'Remote work is turned off for this project.',
        code: OrcaErrorCode.remoteWorkDisabled,
      );
    }
    final serverMessage = _errorMessage(body);
    final message = serverMessage ?? 'The request failed (HTTP $status).';
    final code = serverMessage == null ? OrcaErrorCode.requestFailed : null;
    final detail = serverMessage == null ? '$status' : null;
    return status == 401
        ? ApiUnauthorizedException(message, code: code, detail: detail)
        : ApiHttpException(status, message, code: code, detail: detail);
  }

  /// The message from a Nest error response (`{"message": "…"}` or a list); otherwise `null`.
  String? _errorMessage(String body) {
    final Object? json = _tryDecode(body);
    return switch (json) {
      {'message': String message} when message.isNotEmpty => message,
      {'message': [String first, ...]} when first.isNotEmpty => first,
      _ => null,
    };
  }

  /// The machine-readable `code` of an error response, if any.
  String? _errorCode(String body) => switch (_tryDecode(body)) {
    {'code': String code} => code,
    _ => null,
  };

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
