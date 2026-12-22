import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/services.dart' show rootBundle;
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/core/wire.dart';
import 'package:orca_mobile/src/realtime/live_connection.dart';

/// Address the API client uses in demo mode. It is never resolved: every request ends in [DemoBackend].
final Uri demoBaseUrl = Uri.parse('https://demo.hello-orca.invalid');

/// Session value of the demo mode (never sent anywhere).
const String demoSession = 'demo';

/// Loads the picture used for the demo screenshots.
typedef DemoImageLoader = Future<Uint8List> Function();

Future<Uint8List> _loadBundledImage() async {
  final data = await rootBundle.load('assets/demo/preview.png');
  return data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
}

typedef _Json = Map<String, Object?>;

String _text(Map<String, Object?> json, String key) => switch (json[key]) {
  final String value => value,
  _ => '',
};

/// The whole hello-orca API in memory, for the review mode of the app stores.
///
/// It answers the same requests as a server, in the same JSON shapes, so that the app runs unchanged on top of it.
/// Nothing leaves the device: there is no socket, no DNS lookup and no file outside the app. Writing actions (send a
/// message, answer a question, approve a plan or a change set, upload a photo) change the data in memory and send live
/// events like the server; agents answer with simulated replies. Everything is gone after signing out.
class DemoBackend extends http.BaseClient {
  DemoBackend({
    DateTime? now,
    this.replyDelay = const Duration(milliseconds: 1400),
    DemoImageLoader? loadImage,
  }) : _loadImage = loadImage ?? _loadBundledImage {
    _seed((now ?? DateTime.now()).toUtc());
  }

  /// How long simulated agents take to answer.
  final Duration replyDelay;
  final DemoImageLoader _loadImage;

  final StreamController<String> _events = StreamController<String>.broadcast();
  final List<_Json> _messages = <_Json>[];
  final Map<String, _Json> _jobs = <String, _Json>{};
  final Map<String, List<_Json>> _repositories = <String, List<_Json>>{};
  final Map<String, _Json> _changeSets = <String, _Json>{};
  final Map<String, List<_Json>> _output = <String, List<_Json>>{};
  final Map<String, _Json> _plans = <String, _Json>{};
  final Map<String, ({String name, String mimeType, Uint8List bytes})> _files =
      {};
  final List<_Json> _projects = <_Json>[];
  final List<_Json> _chats = <_Json>[];

  /// Knowledge entries per project (list shape plus `sources` and `history`), relations and settings.
  final Map<String, List<_Json>> _knowledge = <String, List<_Json>>{};
  final List<({String from, String to, String kind})> _knowledgeEdges = [];
  final Map<String, _Json> _knowledgeSettings = <String, _Json>{};

  /// Boards per project (`BoardSummary` without counts) and elements per board.
  final Map<String, List<_Json>> _boards = <String, List<_Json>>{};
  final Map<String, List<_Json>> _board = <String, List<_Json>>{};

  /// Changes made on a board in the demo (the version grows with each operation).
  final Map<String, int> _boardEdits = <String, int>{};

  /// Files of the demo projects; `text == null` serves the bundled picture.
  final Map<String, ({_Json json, String? text})> _projectFiles = {};

  /// IDs of the files the reference "Mira" uses; they stay its files when they are moved.
  final Set<String> _miraFiles = {};
  final List<_Json> _runners = <_Json>[];
  final List<Timer> _timers = <Timer>[];
  int _nextId = 1;
  int _nextJobNumber = 1;
  bool _closed = false;

  static const String _attachmentId = 'de300000-0000-4000-8000-000000000001';

  late final Map<String, Object?> user = {
    'id': _id(),
    'email': 'review@hello-orca.app',
    'displayName': 'Demo user',
    'isInstanceAdmin': false,
  };
  late final _Json _workspace = {
    'id': _id(),
    'name': 'Demo workspace',
    'role': 'owner',
  };
  late final String _runnerId = _id();
  late final String _hostId = _id();

  late final List<_Json> _candidates = [
    _candidate(
      'agent',
      'coordinator',
      'Coordinator',
      'Plans and hands out work',
    ),
    _candidate('agent', 'frontend', 'Frontend', 'Team App'),
    _candidate('agent', 'backend', 'Backend', 'Team App'),
    _candidate('team', 'app', 'Team App', null),
    _candidate('user', 'demo', 'Demo user', null),
  ];

  /// Live events for [connect]; also used by tests.
  Stream<String> get events => _events.stream;

  /// Opens the "live connection": it delivers the events of this backend and sends nothing anywhere.
  Future<LiveConnection> connect(Uri uri, Map<String, String> headers) async =>
      _DemoLiveConnection(_events.stream);

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final body = request is http.Request ? request.bodyBytes : Uint8List(0);
    final segments = request.url.pathSegments;
    final api = segments.indexOf('api');
    final path = api == -1 ? segments : segments.sublist(api + 1);
    try {
      return await _route(request.method, path, request.url, body);
    } on _NotFound {
      return _json({'message': 'This is not available in demo mode.'}, 404);
    } on FormatException {
      return _json({'message': 'Invalid request.'}, 400);
    }
  }

  @override
  void close() {
    _closed = true;
    for (final timer in _timers) {
      timer.cancel();
    }
    unawaited(_events.close());
  }

  // ------------------------------------------------------------------ Routing

  Future<http.StreamedResponse> _route(
    String method,
    List<String> path,
    Uri url,
    Uint8List body,
  ) async {
    switch ((method, path)) {
      case ('POST', ['auth', 'login']):
        return _json(user, 200, {
          'set-cookie': 'orca_session=$demoSession; Path=/',
        });
      case ('GET', ['auth', 'me']):
        return _json(user);
      case ('POST', ['auth', 'logout']):
        return _empty();
      case ('GET', ['access-tokens']):
        return _json(_accessTokenList());
      case ('POST', ['access-tokens']):
        return _json(_createAccessToken(_decode(body)), 201);
      case ('DELETE', ['access-tokens', final id]):
        return _json(_revokeAccessToken(id));
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', 'health'],
      ):
        return _json(_knowledgeHealth(project));
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', 'export.zip'],
      ):
        return _bytes(
          _knowledgeExport(
            project,
            proposed: url.queryParameters['includeProposed'] == 'true',
          ),
          'application/zip',
        );
      case ('GET', ['workspaces']):
        return _json({
          'workspaces': [_workspace],
        });
      case ('GET', ['workspaces', _, 'projects']):
        return _json({'projects': _projects});
      case ('GET', ['workspaces', _, 'chat-activity']):
        // Demo jobs only run; nothing waits for the reviewer.
        final running = {
          for (final job in _jobs.values)
            if (const {'queued', 'running'}.contains(job['status']))
              job['projectId'],
        };
        return _json({
          'activity': [
            for (final project in running)
              {
                'projectId': project,
                'chatId': null,
                'state': 'working',
                'reasons': <String>[],
                'working': true,
              },
          ],
          'knowledgeReview': [
            for (final project in _knowledge.keys)
              if (_knowledgeSettingsOf(project)['reviewCountsAsWaiting'] ==
                      true &&
                  _proposedCount(project) > 0)
                {'projectId': project, 'count': _proposedCount(project)},
          ],
        });
      case ('GET', ['workspaces', _, 'projects', final project, 'messages']):
        final thread = url.queryParameters['threadId'];
        final chat = thread == null ? url.queryParameters['chatId'] : null;
        return _json({
          'messages': [
            for (final message in _messages)
              if (message['projectId'] == project &&
                  message['threadId'] == thread &&
                  (thread != null || message['chatId'] == chat))
                message,
          ],
          'nextCursor': null,
        });
      case ('POST', ['workspaces', _, 'projects', final project, 'messages']):
        return _json(_postMessage(project, _decode(body)));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'questions',
          final question,
          'answer',
        ],
      ):
        return _json(_answer(project, question, _decode(body)));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'questions',
          final question,
          'review',
        ],
      ):
        return _json(_answerReview(project, question, _decode(body)));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'references',
          final slug,
          'images',
        ],
      ):
        return _json(
          _references(project).firstWhere(
            (reference) => reference['slug'] == slug,
            orElse: () => throw const _NotFound(),
          ),
        );
      case ('PUT', ['workspaces', _, 'projects', _, 'chat-uploads']):
        return _json(_upload(url.queryParameters['name'] ?? 'photo.jpg', body));
      case (
        'GET',
        ['workspaces', _, 'projects', _, 'files', final file, 'content'],
      ):
        final stored = _files[file];
        if (stored != null) {
          return _bytes(stored.bytes, stored.mimeType);
        }
        final seeded = _projectFiles[file] ?? (throw const _NotFound());
        final text = seeded.text;
        return _bytes(
          text == null ? await _loadImage() : utf8.encode(text),
          _text(seeded.json, 'mimeType'),
        );
      case ('GET', ['workspaces', _, 'projects', final project, 'files']):
        final files = [
          for (final file in _projectFiles.values)
            if (file.json['projectId'] == project) file.json,
        ];
        return _json({
          'files': files,
          'references': [
            for (final file in files)
              if (_miraFiles.contains(file['id']))
                {'fileId': file['id'], 'slug': 'mira', 'name': 'Mira'},
          ],
          'usedBytes': files.fold<int>(
            0,
            (sum, file) => sum + (file['sizeBytes'] as int? ?? 0),
          ),
          'quotaBytes': 2 * 1024 * 1024 * 1024,
          'fileMaxBytes': 25 * 1024 * 1024,
        });
      case ('GET', ['workspaces', _, 'projects', final project, 'references']):
        return _json({'references': _references(project)});
      case (
        'POST',
        ['workspaces', _, 'projects', final project, 'files', 'move'],
      ):
        return _json(_moveFiles(project, _decode(body)));
      case ('POST', ['workspaces', _, 'projects', _, 'files', 'archive']):
        // An empty ZIP archive (only the end-of-central-directory record): the demo has no file contents to pack.
        return _bytes(
          Uint8List.fromList([
            0x50, 0x4b, 0x05, 0x06, ..._zeros(18), //
          ]),
          'application/zip',
        );
      case (
        'POST',
        ['workspaces', _, 'projects', _, 'jobs', final job, 'chain'],
      ):
        final held = _job(job);
        final proceed = switch (_decode(body)) {
          {'action': 'continue'} => true,
          _ => false,
        };
        _updateJob(held, {
          'chainHeld': false,
          'status': proceed ? 'running' : 'cancelled',
          'queueReason': null,
          'activity': proceed ? 'Continuing the chain' : null,
        });
        return _json(held);
      case ('GET', ['workspaces', _, 'projects', final project, 'chats']):
        return _json({
          'chats': [
            for (final chat in _chats)
              if (chat['projectId'] == project) chat,
          ],
        });
      case ('GET', ['workspaces', _, 'projects', final project, 'boards']):
        return _json({
          'boards': [
            for (final board in _boardsOf(project)) _boardSummary(board),
          ],
        });
      case ('POST', ['workspaces', _, 'projects', final project, 'boards']):
        final board = <String, Object?>{
          'id': _id(),
          'name': _nameOf(body),
          'createdAt': _time(0),
        };
        _boardsOf(project).add(board);
        _board[_text(board, 'id')] = <_Json>[];
        return _json(_boardSummary(board), 201);
      case (
        'PATCH',
        ['workspaces', _, 'projects', final project, 'boards', final id],
      ):
        final board = _boardsOf(project).firstWhere(
          (board) => board['id'] == id,
          orElse: () => throw const _NotFound(),
        );
        board['name'] = _nameOf(body);
        return _json(_boardSummary(board));
      case (
        'DELETE',
        ['workspaces', _, 'projects', final project, 'boards', final id],
      ):
        _boardsOf(project).removeWhere((board) => board['id'] == id);
        _board.remove(id);
        return _empty();
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'boards', final id],
      ):
        final board = _boardsOf(project).firstWhere(
          (board) => board['id'] == id,
          orElse: () => throw const _NotFound(),
        );
        final elements = _board[id] ?? const <_Json>[];
        return _json({
          'board': _boardSummary(board),
          'version': _boardVersion(id),
          'elements': elements,
          'events': const <Object?>[],
        });
      case (
        'GET',
        ['workspaces', _, 'projects', _, 'boards', final id, 'changes'],
      ):
        return _json({
          'version': _boardVersion(id),
          'elements': const <Object?>[],
          'deleted': const <Object?>[],
          'events': const <Object?>[],
          'reset': false,
        });
      case (
        'POST',
        ['workspaces', _, 'projects', _, 'boards', final id, 'ops'],
      ):
        return _json(_applyBoardOps(id, _decode(body)));
      case ('PUT', ['workspaces', _, 'projects', _, 'files', 'content']):
        final path = url.queryParameters['path'] ?? 'board/image.png';
        final stored = _upload(path.split('/').last, body);
        stored['path'] = path;
        return _json(stored);
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'thread-images'],
      ):
        return _json({
          'images': [
            for (final message in _messages)
              if (message['projectId'] == project &&
                  message['threadId'] != null)
                for (final attachment in _list(message['attachments']))
                  {
                    'threadId': message['threadId'],
                    'messageId': message['id'],
                    'attachment': attachment,
                  },
          ],
        });
      case ('GET', ['workspaces', _, 'projects', _, 'attachments', _]):
        return _bytes(await _loadImage(), 'image/png');
      case ('GET', ['workspaces', _, 'projects', _, 'mention-candidates']):
        return _json({'candidates': _candidates});
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'context-mention-candidates',
        ],
      ):
        return _json({'candidates': _contextCandidates(project)});
      case ('GET', ['workspaces', _, 'projects', final project, 'jobs']):
        return _json({
          'jobs': [
            for (final job in _jobs.values)
              if (job['projectId'] == project) job,
          ],
        });
      case ('GET', ['workspaces', _, 'projects', _, 'jobs', final job]):
        return _json(_jobDetail(_job(job)));
      case (
        'GET',
        ['workspaces', _, 'projects', _, 'jobs', final job, 'output'],
      ):
        _job(job);
        return _json({
          'entries': _output[job] ?? const <_Json>[],
          'nextAfterSeq': null,
        });
      case ('GET', ['workspaces', _, 'projects', final project, 'runners']):
        return _json({
          'runners': [
            for (final runner in _runners)
              if (runner['projectId'] == project) runner,
          ],
        });
      // Settings are shown read-only in the demo; changing them answers "not available in demo mode".
      case ('GET', ['workspaces', _, 'projects', final project]):
        return _json({
          ...?_projects.where((item) => item['id'] == project).firstOrNull,
          'repositories': [
            {
              'id': _demoRepositoryId,
              'projectId': project,
              'url': 'https://github.com/example/weather-app.git',
              'defaultBranch': 'main',
              'alias': 'weather-app',
              'createdAt': _time(60 * 24 * 12),
            },
          ],
          'plugins': const <String>[],
        });
      case ('GET', ['workspaces', _, 'projects', final project, 'teams']):
        return _json({
          'teams': [_demoTeam(project: project)],
        });
      case ('GET', ['workspaces', _, 'team-templates']):
        return _json({
          'templates': [_demoTeam()],
        });
      case ('GET', ['workspaces', _, 'model-providers']):
        return _json({'providers': const <_Json>[]});
      case ('GET', ['workspaces', _, 'hosts']):
        return _json({'hosts': const <_Json>[]});
      case ('GET', ['workspaces', _, 'projects', final project, 'knowledge']):
        return _asOf(
          project,
          url.queryParameters['asOf'],
          () => _listKnowledge(project, url.queryParameters),
        );
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'review-count',
        ],
      ):
        return _json({'count': _proposedCount(project)});
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', 'sources'],
      ):
        return _json({
          'sources': _sources[project] ?? const <_Json>[],
          'connectors': const <_Json>[],
          'hosts': const <_Json>[],
          'agents': const <_Json>[],
        });
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'sources',
          final id,
        ],
      ):
        return _json(_sourceById(project, id));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'sources',
          final id,
          'sync',
        ],
      ):
        return _json(_startSync(project, id), 202);
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'sources',
          final id,
          'runs',
        ],
      ):
        _sourceById(project, id);
        return _json({'runs': _syncRuns[id] ?? const <_Json>[]});
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', 'documents'],
      ):
        return _json(_listDocuments(project, url.queryParameters));
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'documents',
          final id,
        ],
      ):
        return _json(
          (_documents[project] ?? const <_Json>[])
                  .where((document) => document['id'] == id)
                  .firstOrNull ??
              (throw const _NotFound()),
        );
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'maintenance',
        ],
      ):
        return _json(_flaggedCount(project));
      case (
        'PUT',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'maintenance',
        ],
      ):
        return _json(_updateMaintenance(project, _decode(body)));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'maintenance',
          'run',
        ],
      ):
        return _json(_runMaintenance(project), 202);
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'from-board-element',
        ],
      ):
        return _json(_knowledgeFromBoardElement(project, _decode(body)), 201);
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', 'settings'],
      ):
        return _json(_knowledgeSettingsOf(project));
      case (
        'PUT',
        ['workspaces', _, 'projects', final project, 'knowledge', 'settings'],
      ):
        return _json(_updateKnowledgeSettings(project, _decode(body)));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'bulk-approve',
        ],
      ):
        return _json(_bulkApproveKnowledge(project, _decode(body)));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'from-message',
        ],
      ):
        return _json(_knowledgeFromMessage(project, _decode(body)));
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', 'graph'],
      ):
        return _asOf(
          project,
          url.queryParameters['asOf'],
          () => _knowledgeGraph(project, url.queryParameters),
        );
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', 'coverage'],
      ):
        return _json(_knowledgeCoverage(project));
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'starter-suggestions',
        ],
      ):
        return _json({'suggestions': _starterSuggestions(project)});
      case (
        'POST',
        ['workspaces', _, 'projects', final project, 'knowledge', 'starter'],
      ):
        return _json(_applyStarter(project, _decode(body)));
      case (
        'POST',
        ['workspaces', _, 'projects', final project, 'knowledge', 'briefing'],
      ):
        return _json(_startBriefing(project), 201);
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          'hints',
          final hint,
          'answer',
        ],
      ):
        return _answerHint(project, hint, _decode(body));
      case (
        'GET',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          final entry,
          'trace',
        ],
      ):
        return _json(_knowledgeTrace(project, entry));
      case (
        'GET',
        ['workspaces', _, 'projects', final project, 'knowledge', final entry],
      ):
        return _asOf(
          project,
          url.queryParameters['asOf'],
          () => _knowledgeDetail(project, entry),
        );
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          final entry,
          'approve',
        ],
      ):
        _reviewKnowledge(project, entry, approve: true);
        return _json({'id': entry, 'status': 'approved'});
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          final project,
          'knowledge',
          final entry,
          'reject',
        ],
      ):
        final reason = switch (_decode(body)) {
          {'reason': final String reason} when reason.trim().isNotEmpty =>
            reason.trim(),
          _ => throw const FormatException('reason'),
        };
        _reviewKnowledge(project, entry, approve: false, reason: reason);
        return _json({'id': entry, 'status': 'rejected'});
      case ('GET', ['workspaces', _, 'projects', _, 'merge-settings']):
        return _json({
          'mergeOrder': const <String>[],
          'mergeMethod': 'squash',
          'membersMayMerge': false,
          'autoMerge': false,
        });
      case ('GET', ['workspaces', _, 'projects', _, 'coordinator']):
        return _json({
          'planApprovalRequired': true,
          'maxParallelJobs': 2,
          'prompt':
              'You plan the work and hand it to the teams of the project.',
          'handle': 'coordinator',
          'capability': 'claude',
          'model': null,
          'effort': null,
          'providerId': null,
        });
      case ('GET', ['workspaces', _, 'projects', _, 'files', 'quota']):
        return _json({
          'quotaBytes': 1024 * 1024 * 1024,
          'isCustom': false,
          'defaultQuotaBytes': 1024 * 1024 * 1024,
          'usedBytes': 3 * 1024 * 1024,
        });
      case ('GET', ['workspaces', _, 'projects', _, 'plans', final plan]):
        return _json(_plan(plan));
      case (
        'POST',
        ['workspaces', _, 'projects', _, 'plans', final plan, 'approve'],
      ):
        return _json(_decidePlan(plan, approve: true));
      case (
        'POST',
        ['workspaces', _, 'projects', _, 'plans', final plan, 'reject'],
      ):
        return _json(_decidePlan(plan, approve: false));
      case (
        'POST',
        [
          'workspaces',
          _,
          'projects',
          _,
          'jobs',
          final job,
          'change-set',
          'approve-and-merge',
        ],
      ):
        return _json(_merge(job));
      default:
        throw const _NotFound();
    }
  }

  // ------------------------------------------------------------------ Writing actions

  _Json _postMessage(String project, Object? request) {
    final (body, thread, fileIds) = switch (request) {
      {'body': final String body, 'threadId': final String? thread} => (
        body.trim(),
        thread,
        switch (request['fileIds']) {
          final List<Object?> ids => ids.whereType<String>().toList(),
          _ => const <String>[],
        },
      ),
      _ => throw const FormatException('message'),
    };
    if (body.isEmpty && fileIds.isEmpty) {
      throw const FormatException('empty');
    }
    final message = _message(
      project: project,
      kind: 'human',
      body: body,
      thread: thread,
      chat: switch (request['chatId']) {
        final String id when thread == null => id,
        _ => null,
      },
      files: [for (final id in fileIds) ?_chatFile(id)],
    );
    _later(() => _replyTo(project, message));
    return message;
  }

  /// A simulated agent answers a message: in the thread the job's agent, in the main chat the mentioned agent or the
  /// coordinator.
  void _replyTo(String project, _Json message) {
    final thread = message['threadId'];
    final body = message['body'];
    if (thread is String) {
      final job = _jobs.values
          .where((job) => job['threadRootMessageId'] == thread)
          .firstOrNull;
      final name = job?['agentName'];
      final reply = _message(
        project: project,
        kind: 'agent',
        author: name is String ? name : 'Agent',
        body:
            'Thanks, noted. In the demo mode I only answer with this simulated reply; '
            'on your own hello-orca server I would now continue the job.',
        thread: thread,
        job: job?['id'] as String?,
      );
      _emit('messageCreated', project, reply);
      if (job != null) {
        _updateJob(job, {'latestReply': _reply(reply)});
      }
      return;
    }
    final handle = RegExp(r'@([a-z0-9-]+)')
        .firstMatch(body is String ? body : '')
        ?.group(1);
    final agent = switch (handle) {
      'frontend' => 'Frontend',
      'backend' => 'Backend',
      _ => 'Coordinator',
    };
    final reply = _message(
      project: project,
      kind: 'agent',
      author: agent,
      chat: switch (message['chatId']) {
        final String id => id,
        _ => null,
      },
      body:
          '**Demo mode:** this reply is simulated on your device. On a real hello-orca server, $agent would now '
          'start a job for this request and report back here.',
    );
    _emit('messageCreated', project, reply);
  }

  _Json _answer(String project, String questionId, Object? request) {
    final (choice, text) = switch (request) {
      {'choice': final int? choice, 'text': final String text} => (
        choice,
        text.trim(),
      ),
      {'choice': final int? choice} => (choice, ''),
      _ => throw const FormatException('answer'),
    };
    final questions = [
      for (final message in _messages)
        if (_questionId(message) == questionId) message,
    ];
    if (questions.isEmpty) {
      throw const _NotFound();
    }
    final original = questions.firstWhere(
      (message) => _question(message)['mirror'] != true,
      orElse: () => questions.first,
    );
    final options = _list(_question(original)['options']);
    final label = choice != null && choice >= 0 && choice < options.length
        ? switch (options[choice]) {
            {'label': final String text} => text,
            _ => null,
          }
        : null;
    final answerBody = [?label, if (text.isNotEmpty) text].join(' · ');
    final thread = _question(original)['threadId'] ?? original['threadId'];
    final answer = _message(
      project: project,
      kind: 'human',
      body: answerBody,
      thread: thread is String ? thread : null,
    );
    for (final message in questions) {
      message['question'] = {
        ..._question(message),
        'status': 'answered',
        'answerMessageId': answer['id'],
        'choice': choice,
        'answerText': text.isEmpty ? null : text,
        'answeredBy': user['displayName'],
      };
      _emit('messageUpdated', project, message);
    }
    _emit('messageCreated', project, answer);
    final jobId = original['jobId'];
    final job = jobId is String ? _jobs[jobId] : null;
    if (job != null) {
      _updateJob(job, {
        'status': 'running',
        'activity': 'Adding the unit switch to the settings',
      });
      _later(() {
        final reply = _message(
          project: project,
          kind: 'agent',
          author: _text(job, 'agentName'),
          body:
              'Thanks! I will go with **${label ?? text}** and show the switch under Settings → Units.',
          thread: _text(job, 'threadRootMessageId'),
          job: _text(job, 'id'),
        );
        _emit('messageCreated', project, reply);
        _updateJob(job, {'latestReply': _reply(reply)});
      });
    }
    return answer;
  }

  _Json _answerReview(String project, String questionId, Object? request) {
    final (verdicts, comment) = switch (request) {
      {'verdicts': final List<Object?> verdicts, 'comment': String comment} => (
        verdicts,
        comment.trim(),
      ),
      _ => throw const FormatException('review'),
    };
    final questions = [
      for (final message in _messages)
        if (_questionId(message) == questionId) message,
    ];
    if (questions.isEmpty) {
      throw const _NotFound();
    }
    final approved = verdicts
        .where((verdict) => verdict is _Json && verdict['approved'] == true)
        .length;
    final thread = _question(questions.first)['threadId'];
    final answer = _message(
      project: project,
      kind: 'human',
      body: [
        'Reviewed: $approved of ${verdicts.length} images approved.',
        if (comment.isNotEmpty) comment,
      ].join('\n\n'),
      thread: thread is String ? thread : null,
    );
    for (final message in questions) {
      final question = _question(message);
      message['question'] = {
        ...question,
        'status': 'answered',
        'answerMessageId': answer['id'],
        'answerText': comment.isEmpty ? null : comment,
        'answeredBy': user['displayName'],
        'review': switch (question['review']) {
          final _Json review => {...review, 'verdicts': verdicts},
          _ => null,
        },
      };
      _emit('messageUpdated', project, message);
    }
    _emit('messageCreated', project, answer);
    final jobId = questions.first['jobId'];
    final job = jobId is String ? _jobs[jobId] : null;
    if (job != null) {
      _updateJob(job, {
        'status': 'running',
        'activity': 'Working on the review',
      });
    }
    return answer;
  }

  _Json _upload(String name, Uint8List bytes) {
    final id = _id();
    final mimeType = _mimeType(name);
    _files[id] = (name: name, mimeType: mimeType, bytes: bytes);
    return {
      'id': id,
      'path': 'chat/$name',
      'mimeType': mimeType,
      'sizeBytes': bytes.length,
    };
  }

  _Json _decidePlan(String planId, {required bool approve}) {
    final plan = _plan(planId);
    if (plan['status'] != 'proposed') {
      return plan;
    }
    plan
      ..['status'] = approve ? 'approved' : 'rejected'
      ..['approvedByName'] = approve ? user['displayName'] : null
      ..['approvedAt'] = approve ? _time(0) : null
      ..['canApprove'] = false
      ..['canEdit'] = false;
    final message = _messages
        .where((message) => message['planId'] == planId)
        .firstOrNull;
    if (message != null) {
      _emit('messageUpdated', _text(message, 'projectId'), message);
    }
    return plan;
  }

  _Json _merge(String jobId) {
    final job = _job(jobId);
    final changeSet = _changeSets[jobId];
    if (changeSet == null) {
      throw const _NotFound();
    }
    changeSet
      ..['status'] = 'merged'
      ..['approvedById'] = user['id']
      ..['approvedByName'] = user['displayName']
      ..['approvedAt'] = _time(0)
      ..['mergedAt'] = _time(0)
      ..['canApprove'] = false;
    for (final repository in _repositories[jobId] ?? const <_Json>[]) {
      repository['prState'] = 'merged';
    }
    _updateJob(job, {'changeSetStatus': 'merged', 'pendingDecision': null});
    return changeSet;
  }

  // ------------------------------------------------------------------ Demo data

  void _seed(DateTime now) {
    _now = now;
    final weather = _project('Weather App', 'Forecast app for iOS and Android');
    final website = _project('Company Website', 'Marketing site and blog');
    _runners.add({
      'id': _runnerId,
      'projectId': weather,
      'hostId': _hostId,
      'hostName': 'build-server',
      'ownerId': user['id'],
      'ownerName': user['displayName'],
      'policy': 'own_only',
      'state': 'running',
      'error': null,
      'createdAt': _time(300),
      'stoppedAt': null,
      'lastHeartbeatAt': _time(0),
    });

    // A plan by the coordinator, waiting for approval.
    final planRoot = _message(
      project: weather,
      kind: 'human',
      body: '@coordinator Plan the 2.0 release: offline mode, a 7-day forecast and weather alerts.',
      minutesAgo: 180,
      author: _text(user, 'displayName'),
    );
    final coordinatorJob = _addJob(
      project: weather,
      root: planRoot,
      agent: ('coordinator', 'Coordinator', 'Coordination'),
      instruction: _text(planRoot, 'body'),
      status: 'succeeded',
      startedMinutesAgo: 179,
      finishedMinutesAgo: 176,
      coordinator: true,
    );
    _message(
      project: weather,
      kind: 'agent',
      author: 'Coordinator',
      thread: _text(planRoot, 'id'),
      job: _text(coordinatorJob, 'id'),
      minutesAgo: 177,
      body:
          'I looked at the app and split the release into three jobs. The alerts need the offline cache first, '
          'so they wait for it. The plan is in the main chat for your approval.',
    );
    final planId = _id();
    final planMessage = _message(
      project: weather,
      kind: 'agent',
      author: 'Coordinator',
      body: 'Here is my plan for 2.0. Approve it and I will hand out the jobs.',
      minutesAgo: 176,
      plan: planId,
    );
    _plans[planId] = {
      'id': planId,
      'projectId': weather,
      'coordinatorJobId': coordinatorJob['id'],
      'coordinatorJobNumber': coordinatorJob['number'],
      'messageId': planMessage['id'],
      'status': 'proposed',
      'summary':
          'Release 2.0 in three steps; alerts build on the offline cache.',
      'requestedByName': user['displayName'],
      'approvedByName': null,
      'approvedAt': null,
      'createdAt': _time(176),
      'tasks': [
        _task(
          'offline',
          'backend',
          'Backend',
          'Cache forecasts on the device for offline use.',
          const [],
        ),
        _task(
          'forecast',
          'frontend',
          'Frontend',
          'Build the 7-day forecast screen.',
          const [],
        ),
        _task(
          'alerts',
          'backend',
          'Backend',
          'Send push alerts for storms and heavy rain.',
          const ['offline'],
        ),
      ],
      'canEdit': false,
      'canApprove': true,
    };

    // A finished job with an open change set and a formatted report.
    final cacheRoot = _message(
      project: weather,
      kind: 'human',
      body: '@backend Cache the forecasts so the app also works offline.',
      minutesAgo: 140,
      author: _text(user, 'displayName'),
    );
    final cacheJob = _addJob(
      project: weather,
      root: cacheRoot,
      agent: ('backend', 'Backend', 'App'),
      instruction: 'Cache the forecasts so the app also works offline.',
      status: 'succeeded',
      startedMinutesAgo: 139,
      finishedMinutesAgo: 118,
      changeSet: 'open',
    );
    _updateJob(cacheJob, {
      'verify': {'ok': true, 'repairRounds': 1, 'command': 'flutter test'},
    }, emit: false);
    final cacheReport = _message(
      project: weather,
      kind: 'agent',
      author: 'Backend',
      thread: _text(cacheRoot, 'id'),
      job: _text(cacheJob, 'id'),
      minutesAgo: 118,
      body: '''
Done: forecasts are cached for **24 hours** and shown when there is no connection.

**Changes**
- `lib/data/forecast_cache.dart`: new cache with expiry
- `lib/data/forecast_repository.dart`: reads the cache first when offline
- 6 new tests, all green

```dart
final cached = await cache.read(city);
if (cached != null && !cached.isExpired(now)) {
  return cached.forecast;
}
```

| Check | Result |
| --- | --- |
| Unit tests | 48 passed |
| Analyzer | no issues |

Pull request: [weather-app#42](https://github.com/example/weather-app/pull/42)''',
    );
    _updateJob(cacheJob, {'latestReply': _reply(cacheReport)}, emit: false);
    _output[_text(cacheJob, 'id')] = [
      _outputEntry(1, 135, [
        ('status', 'Checked out weather-app\n'),
        ('text', 'Reading the data layer first.\n'),
        ('tool', '› Write lib/data/forecast_cache.dart\n'),
        ('tool', '› Edit lib/data/forecast_repository.dart\n'),
        ('tool', '› Bash flutter test\n'),
        ('status', '48 tests passed\n'),
        (
          'status',
          'Pushed orca/job-${cacheJob['number']}, opened pull request #42\n',
        ),
      ]),
    ];

    // A running job with a screenshot in its thread.
    final forecastRoot = _message(
      project: weather,
      kind: 'human',
      body:
          '@frontend Build the 7-day forecast screen with a temperature chart.',
      minutesAgo: 70,
      author: _text(user, 'displayName'),
    );
    final forecastJob = _addJob(
      project: weather,
      root: forecastRoot,
      agent: ('frontend', 'Frontend', 'App'),
      instruction: 'Build the 7-day forecast screen with a temperature chart.',
      status: 'running',
      startedMinutesAgo: 68,
      activity: 'Running the widget tests for the chart',
      model: 'claude-sonnet',
    );
    final preview = _message(
      project: weather,
      kind: 'agent',
      author: 'Frontend',
      thread: _text(forecastRoot, 'id'),
      job: _text(forecastJob, 'id'),
      minutesAgo: 12,
      body: 'First version of the forecast screen, this is how it looks in the emulator:',
      attachments: [
        {
          'id': _attachmentId,
          'mimeType': 'image/png',
          'fileName': 'forecast-screen.png',
          'sizeBytes': 18836,
        },
      ],
    );
    _updateJob(forecastJob, {'latestReply': _reply(preview)}, emit: false);
    _output[_text(forecastJob, 'id')] = [
      _outputEntry(1, 60, [
        ('status', 'Checked out weather-app\n'),
        ('text', 'Building the screen and the chart widget.\n'),
        ('tool', '› Write lib/ui/forecast_screen.dart\n'),
        ('tool', '› Write lib/ui/temperature_chart.dart\n'),
        ('tool', '› Bash flutter test test/ui\n'),
      ]),
    ];

    // A job waiting for an answer: the question appears in its thread and in the main chat.
    final unitsRoot = _message(
      project: weather,
      kind: 'human',
      body: '@frontend Add a switch between °C and °F to the settings.',
      minutesAgo: 30,
      author: _text(user, 'displayName'),
    );
    final unitsJob = _addJob(
      project: weather,
      root: unitsRoot,
      agent: ('frontend', 'Frontend', 'App'),
      instruction: 'Add a switch between °C and °F to the settings.',
      status: 'waiting_for_input',
      startedMinutesAgo: 28,
    );
    // A job held by loop protection: the chain reached its limit and waits for "Continue" or "Stop".
    final chainRoot = _message(
      project: weather,
      kind: 'human',
      body: '@frontend Polish the empty states.',
      minutesAgo: 20,
      author: _text(user, 'displayName'),
    );
    final chainJob = _addJob(
      project: weather,
      root: chainRoot,
      agent: ('frontend', 'Frontend', 'App'),
      instruction: 'Polish the empty states.',
      status: 'queued',
      startedMinutesAgo: 19,
    );
    _message(
      project: weather,
      kind: 'agent',
      author: 'Frontend',
      thread: _text(chainRoot, 'id'),
      job: _text(chainJob, 'id'),
      minutesAgo: 19,
      body: 'Waiting: the automatic chain behind this task reached its limit.',
    );
    _updateJob(chainJob, {
      'chainHeld': true,
      'queueReason':
          'Loop protection: this chain has reached its limit (25 jobs)',
    }, emit: false);
    final questionId = _id();
    _Json question({required bool mirror}) => {
      'id': questionId,
      'status': 'pending',
      'answerMessageId': null,
      'options': [
        {
          'label': 'Follow the device',
          'description': 'Use the unit of the phone\'s region.',
        },
        {
          'label': 'Always °C',
          'description': 'Celsius until the user changes it.',
        },
      ],
      'recommended': 0,
      'choice': null,
      'answerText': null,
      'answeredBy': null,
      'threadId': unitsRoot['id'],
      'mirror': mirror,
    };
    const questionText = 'Which unit should new users see first?';
    _message(
      project: weather,
      kind: 'agent',
      author: 'Frontend',
      thread: _text(unitsRoot, 'id'),
      job: _text(unitsJob, 'id'),
      minutesAgo: 5,
      body: questionText,
      question: question(mirror: false),
    );
    _message(
      project: weather,
      kind: 'agent',
      author: 'Frontend',
      job: _text(unitsJob, 'id'),
      minutesAgo: 5,
      body: questionText,
      question: question(mirror: true),
    );

    _seedFiles(weather);
    _seedReview(weather);

    // Second project: a merged job.
    final siteRoot = _message(
      project: website,
      kind: 'human',
      body: '@frontend Add a dark mode to the blog.',
      minutesAgo: 60 * 26,
      author: _text(user, 'displayName'),
    );
    final siteJob = _addJob(
      project: website,
      root: siteRoot,
      agent: ('frontend', 'Frontend', 'App'),
      instruction: 'Add a dark mode to the blog.',
      status: 'succeeded',
      startedMinutesAgo: 60 * 26 - 1,
      finishedMinutesAgo: 60 * 25,
      changeSet: 'merged',
    );
    final siteReply = _message(
      project: website,
      kind: 'agent',
      author: 'Frontend',
      thread: _text(siteRoot, 'id'),
      job: _text(siteJob, 'id'),
      minutesAgo: 60 * 25,
      body: 'Dark mode is live: it follows the system setting and can be switched in the footer.',
    );
    _updateJob(siteJob, {'latestReply': _reply(siteReply)}, emit: false);

    _seedChats(weather);
    _seedBoard(weather);
    _seedKnowledge(weather);
    _seedConnectors(weather);
    _seedKnowledgeCards(weather);
    _seedKnowledgeHints(weather);
  }

  // ------------------------------------------------------------------ Knowledge, stage 4

  /// Answers [read] on the entries as they were at the end of [day] (`asOf`); without a day on today's.
  http.StreamedResponse _asOf(
    String project,
    String? day,
    _Json Function() read,
  ) {
    final until = day == null
        ? null
        : DateTime.tryParse('${day}T23:59:59.999Z');
    final today = _knowledge[project];
    if (until == null || today == null) {
      return _json(read());
    }
    bool before(Object? at) =>
        at is String && !DateTime.parse(at).isAfter(until);
    _knowledge[project] = [
      for (final entry in today)
        if (before(entry['createdAt']))
          {
            ...entry,
            // Approved later: it still waited for its review then.
            if (_list(entry['history']).any(
              (item) =>
                  item is _Json &&
                  item['action'] == 'approved' &&
                  !before(item['at']),
            ))
              'status': 'proposed',
            if (!before(entry['updatedAt'])) 'updatedAt': entry['createdAt'],
          },
    ];
    try {
      return _json(read());
    } finally {
      _knowledge[project] = today;
    }
  }

  /// The formula of `docs/knowledge.md`, on the project's own entries; the history is made up.
  _Json _knowledgeHealth(String project) {
    final entries = [
      for (final entry in _knowledgeOf(project))
        if (entry['scope'] == 'project' &&
            const {
              'proposed',
              'approved',
              'outdated',
            }.contains(entry['status']))
          entry,
    ];
    int count(bool Function(_Json entry) test) => entries.where(test).length;
    final approved = count((entry) => entry['status'] == 'approved');
    final proposed = count((entry) => entry['status'] == 'proposed');
    final outdated = count(
      (entry) =>
          entry['status'] == 'outdated' || entry['flaggedReason'] != null,
    );
    final ids = {for (final entry in entries) _text(entry, 'id')};
    final edges = _edgesAmong(ids).toList();
    final contradictions = edges
        .where((edge) => edge.kind == 'contradicts')
        .length;
    bool targeted(_Json entry, String kind) =>
        edges.any((edge) => edge.to == entry['id'] && edge.kind == kind);
    final requirements = count((entry) => entry['kind'] == 'requirement');
    final covered = count(
      (entry) =>
          entry['kind'] == 'requirement' && targeted(entry, 'implements'),
    );
    final gaps = count(
      (entry) =>
          (entry['kind'] == 'requirement' && !targeted(entry, 'implements')) ||
          (entry['kind'] == 'decision' && !targeted(entry, 'justifies')),
    );
    double share(int part, int whole) =>
        whole == 0 ? 0 : (part / whole).clamp(0, 1).toDouble();
    final current = approved + proposed;
    final parts = <(String, int, double?)>[
      ('review', 25, share(approved, current)),
      ('freshness', 20, 1 - share(outdated, entries.length)),
      ('consistency', 15, 1 - share(2 * contradictions, entries.length)),
      ('currency', 15, 1),
      ('completeness', 15, 1 - share(gaps, current)),
      ('coverage', 10, requirements == 0 ? null : share(covered, requirements)),
    ];
    var sum = 0.0;
    var weight = 0;
    for (final (_, partWeight, value) in parts) {
      if (value != null) {
        sum += partWeight * value;
        weight += partWeight;
      }
    }
    final score = entries.isEmpty ? null : (100 * sum / weight).round();
    const trend = [-19, -17, -18, -12, -13, -9, -10, -6, -7, -3, -4, -2, 0];
    return {
      'score': score,
      'counts': {
        'entries': entries.length,
        'approved': approved,
        'proposed': proposed,
        'outdated': outdated,
        'contradictions': contradictions,
        'stale': 0,
        'gaps': gaps,
        'requirements': requirements,
        'coveredRequirements': covered,
      },
      'components': [
        for (final (name, partWeight, value) in parts)
          {'name': name, 'weight': partWeight, 'value': value},
      ],
      'history': [
        if (score != null)
          for (final (index, delta) in trend.indexed)
            {
              'day': _time((trend.length - 1 - index) * 60 * 24 * 2 + 1)
                  .substring(0, 10),
              'score': (score + delta).clamp(0, 100),
            },
      ],
    };
  }

  /// A small vault: one uncompressed file per entry and an index.
  Uint8List _knowledgeExport(String project, {required bool proposed}) {
    final entries = [
      for (final entry in _knowledgeOf(project))
        if (entry['status'] == 'approved' ||
            entry['status'] == 'outdated' ||
            (proposed && entry['status'] == 'proposed'))
          entry,
    ];
    final index = entries.map((entry) => '- ${entry['title']}').join('\n');
    return _storedZip({
      'index.md': '# Knowledge\n\n$index\n',
      for (final (number, entry) in entries.indexed)
        '${entry['kind']}/${number + 1}.md':
            '# ${entry['title']}\n\n${entry['body']}\n',
    });
  }

  /// A ZIP archive with the [files] stored without compression.
  static Uint8List _storedZip(Map<String, String> files) {
    List<int> number(int value, int bytes) => [
      for (var i = 0; i < bytes; i++) (value >> (8 * i)) & 0xff,
    ];
    int crc32(List<int> data) {
      var crc = 0xffffffff;
      for (final byte in data) {
        crc ^= byte;
        for (var bit = 0; bit < 8; bit++) {
          crc = (crc >> 1) ^ (0xedb88320 & -(crc & 1));
        }
      }
      return (crc ^ 0xffffffff) & 0xffffffff;
    }

    final local = <int>[];
    final central = <int>[];
    for (final MapEntry(key: name, value: text) in files.entries) {
      final path = utf8.encode(name);
      final data = utf8.encode(text);
      // Version 2.0, UTF-8 names, stored, no time, checksum and sizes.
      final common = [
        ...number(20, 2),
        ...number(0x0800, 2),
        ...number(0, 2),
        ...number(0, 4),
        ...number(crc32(data), 4),
        ...number(data.length, 4),
        ...number(data.length, 4),
        ...number(path.length, 2),
        ...number(0, 2),
      ];
      central.addAll([
        ...number(0x02014b50, 4),
        ...number(20, 2),
        ...common,
        ...number(0, 2),
        ...number(0, 2),
        ...number(0, 2),
        ...number(0, 4),
        ...number(local.length, 4),
        ...path,
      ]);
      local.addAll([...number(0x04034b50, 4), ...common, ...path, ...data]);
    }
    return Uint8List.fromList([
      ...local,
      ...central,
      ...number(0x06054b50, 4),
      ...number(0, 4),
      ...number(files.length, 2),
      ...number(files.length, 2),
      ...number(central.length, 4),
      ...number(local.length, 4),
      ...number(0, 2),
    ]);
  }

  // ------------------------------------------------------------------ Access tokens

  static const String _mcpUrl = 'https://demo.hello-orca.invalid/api/mcp';

  late final List<_Json> _accessTokens = [
    _accessToken(
      name: 'Claude Code on my laptop',
      hint: 'k3Qd',
      scope: 'propose',
      projectIds: const [],
      expiresInDays: 90,
      createdMinutesAgo: 60 * 24 * 12,
      usedMinutesAgo: 90,
    ),
    _accessToken(
      name: 'Cursor',
      hint: '9fTa',
      scope: 'read',
      projectIds: [_text(_projects.first, 'id')],
      expiresInDays: 365,
      createdMinutesAgo: 60 * 24 * 40,
      usedMinutesAgo: 60 * 24 * 3,
    ),
  ];

  List<_Json> get _tokenProjects => [
    for (final project in _projects)
      {
        'id': project['id'],
        'name': project['name'],
        'workspaceName': _workspace['name'],
      },
  ];

  _Json _accessToken({
    required String name,
    required String hint,
    required String scope,
    required List<Object?> projectIds,
    required int? expiresInDays,
    int createdMinutesAgo = 0,
    int? usedMinutesAgo,
  }) => {
    'id': _id(),
    'name': name,
    'hint': hint,
    'scope': scope,
    'allProjects': projectIds.isEmpty,
    'projects': [
      for (final project in _tokenProjects)
        if (projectIds.contains(project['id'])) project,
    ],
    'expiresAt': expiresInDays == null
        ? null
        : _time(createdMinutesAgo - expiresInDays * 60 * 24),
    'revokedAt': null,
    'lastUsedAt': usedMinutesAgo == null ? null : _time(usedMinutesAgo),
    'createdAt': _time(createdMinutesAgo),
  };

  _Json _accessTokenList() => {
    'tokens': _accessTokens,
    'projects': _tokenProjects,
    'mcpUrl': _mcpUrl,
  };

  _Json _createAccessToken(Object? request) {
    if (request
        case {
          'name': final String name,
          'scope': final String scope,
          'allProjects': final bool allProjects,
        }
        when name.trim().isNotEmpty) {
      final secret =
          'orca_pat_demo${_id().replaceAll('-', '').substring(20)}Xy7Q';
      final token = _accessToken(
        name: name.trim(),
        hint: secret.substring(secret.length - 4),
        scope: scope,
        projectIds: allProjects
            ? const <Object?>[]
            : _list(request['projectIds']),
        expiresInDays: switch (request['expiresInDays']) {
          final int days => days,
          _ => null,
        },
      );
      _accessTokens.insert(0, token);
      return {'accessToken': token, 'token': secret};
    }
    throw const FormatException('name, scope and allProjects are required');
  }

  _Json _revokeAccessToken(String id) {
    final token = _accessTokens.where((token) => token['id'] == id).firstOrNull;
    if (token == null) {
      throw const _NotFound();
    }
    token['revokedAt'] = _time(0);
    return {'ok': true};
  }

  // ------------------------------------------------------------------ Knowledge

  int _proposedCount(String project) => [
    for (final entry in _knowledge[project] ?? const <_Json>[])
      if (entry['status'] == 'proposed' && entry['scope'] == 'project') entry,
  ].length;

  _Json _knowledgeSettingsOf(String project) => _knowledgeSettings.putIfAbsent(
    project,
    () => {
      'proactivity': 'ask',
      'trustedSources': ['repo_file', 'human_answer', 'chat_message'],
      'reviewers': 'owner_admin',
      'shareWith': 'none',
      'shareProjectIds': <String>[],
      'reviewCountsAsWaiting': true,
      'lastScan': null,
      'maxHints': 3,
      'suppressedEntryIds': <String>[],
    },
  );

  _Json _updateKnowledgeSettings(String project, Object? request) {
    final settings = _knowledgeSettingsOf(project);
    if (request is! Map<String, Object?> || request.isEmpty) {
      throw const FormatException('settings');
    }
    for (final key in const [
      'proactivity',
      'trustedSources',
      'reviewers',
      'shareWith',
      'shareProjectIds',
      'reviewCountsAsWaiting',
      'maxHints',
      'suppressedEntryIds',
    ]) {
      if (request.containsKey(key)) {
        settings[key] = request[key];
      }
    }
    return settings;
  }

  _Json _knowledgeActor(String kind, String name, {String? jobId}) => {
    'kind': kind,
    'userId': kind == 'user' ? user['id'] : null,
    'jobId': jobId,
    'name': name,
  };

  _Json _addKnowledge(
    String project, {
    required String kind,
    required String status,
    required String title,
    required String body,
    required _Json createdBy,
    required int minutesAgo,
    List<String> tags = const [],
    double? confidence,
    String scope = 'project',
    List<_Json> sources = const [],
  }) {
    final id = _id();
    final entry = <String, Object?>{
      'id': id,
      'baseId': _id(),
      'scope': scope,
      'projectId': scope == 'project' ? project : null,
      'workspaceId': scope == 'instance' ? null : _workspace['id'],
      'kind': kind,
      'status': status,
      'title': title,
      'body': body,
      'tags': tags,
      'confidence': confidence,
      'confidentiality': 'normal',
      'validFrom': null,
      'validUntil': null,
      'supersededBy': null,
      'createdBy': createdBy,
      'createdAt': _time(minutesAgo),
      'updatedAt': _time(minutesAgo),
      'sourceCount': sources.length,
      'rank': null,
      'sources': [
        for (final source in sources) {'id': _id(), ...source},
      ],
      'history': [
        {
          'id': _id(),
          'at': _time(minutesAgo),
          'actor': createdBy,
          'action': 'created',
          'note': null,
          'snapshot': null,
        },
        if (status == 'approved' && createdBy['kind'] != 'user')
          {
            'id': _id(),
            'at': _time(minutesAgo > 30 ? minutesAgo - 30 : 1),
            'actor': _knowledgeActor('user', _text(user, 'displayName')),
            'action': 'approved',
            'note': null,
            'snapshot': null,
          },
      ],
    };
    (_knowledge[project] ??= <_Json>[]).add(entry);
    return entry;
  }

  void _seedKnowledge(String project) {
    final me = _knowledgeActor('user', _text(user, 'displayName'));
    final agent = _knowledgeActor('agent', 'Agent (job #2)');
    final system = _knowledgeActor('system', 'hello-orca');
    final offline = _addKnowledge(
      project,
      kind: 'decision',
      status: 'approved',
      title: 'Forecasts are cached on the device for 6 hours',
      body:
          'The app keeps the last forecast on the device and shows it when there is no network.\n\n'
          '- **Why:** hikers use the app in places without coverage.\n'
          '- **Limit:** after 6 hours the cached forecast is marked as outdated.\n'
          '- **Not covered:** weather alerts, they always need a connection.',
      createdBy: me,
      minutesAgo: 60 * 24 * 9,
      tags: ['offline', 'cache'],
      confidence: 0.95,
      sources: [
        {
          'kind': 'plan',
          'ref': 'Plan: Release 2.0',
          'url': null,
          'excerpt': 'Cache forecasts on the device for offline use.',
        },
        {
          'kind': 'chat_message',
          'ref': _id(),
          'url': null,
          'excerpt': 'Hikers must see something useful without network, six hours is enough.',
        },
      ],
    );
    final alerts = _addKnowledge(
      project,
      kind: 'requirement',
      status: 'approved',
      title: 'Weather alerts need the offline cache first',
      body:
          'Push alerts for storms and heavy rain build on the offline cache: an alert must open with the cached '
          'forecast of the place it is about.',
      createdBy: me,
      minutesAgo: 60 * 24 * 8,
      tags: ['alerts'],
      sources: [
        {
          'kind': 'plan',
          'ref': 'Plan: Release 2.0',
          'url': null,
          'excerpt': null,
        },
      ],
    );
    final units = _addKnowledge(
      project,
      kind: 'rule',
      status: 'approved',
      title: 'Show temperatures in the unit of the device region',
      body: 'Use °C where the device region uses it and °F otherwise. Never convert twice: the API always delivers °C.',
      createdBy: agent,
      minutesAgo: 60 * 24 * 6,
      tags: ['units', 'ui'],
      confidence: 0.9,
      sources: [
        {
          'kind': 'repo_file',
          'ref': 'lib/format/temperature.dart:12',
          'url': null,
          'excerpt': 'String formatTemperature(double celsius, Locale locale)',
        },
      ],
    );
    final mira = _addKnowledge(
      project,
      kind: 'concept',
      status: 'approved',
      title: 'Mira is the mascot of the app',
      body:
          'Mira is a small cloud with a friendly face. She appears on the start screen and in empty states, '
          'never with rain unless the forecast says so.',
      createdBy: system,
      minutesAgo: 60 * 24 * 5,
      tags: ['brand'],
      sources: [
        {'kind': 'reference', 'ref': 'mira', 'url': null, 'excerpt': null},
      ],
    );
    _addKnowledge(
      project,
      kind: 'fact',
      status: 'approved',
      title: 'The weather data comes from one provider',
      body: 'All forecasts come from the provider configured in `config/weather.yaml`. There is no fallback provider.',
      createdBy: me,
      minutesAgo: 60 * 24 * 4,
      tags: ['api'],
      sources: [
        {
          'kind': 'repo_file',
          'ref': 'config/weather.yaml:3',
          'url': null,
          'excerpt': null,
        },
      ],
    );
    _addKnowledge(
      project,
      kind: 'rule',
      status: 'approved',
      title: 'Brand voice: short, friendly, no jargon',
      body: 'Texts in the app and in release notes are short and friendly. No jargon, no exclamation marks.',
      createdBy: me,
      minutesAgo: 60 * 24 * 20,
      tags: ['brand', 'writing'],
      scope: 'workspace',
      sources: [
        {
          'kind': 'manual',
          'ref': 'Workspace guidelines',
          'url': null,
          'excerpt': null,
        },
      ],
    );
    final radar = _addKnowledge(
      project,
      kind: 'decision',
      status: 'proposed',
      title: 'Rain radar uses the provider tiles, not our own rendering',
      body:
          'The rain radar shows the tiles of the weather provider. Rendering our own radar from raw data would '
          'need a server and is not planned for 2.x.',
      createdBy: agent,
      minutesAgo: 95,
      tags: ['radar'],
      confidence: 0.6,
      sources: [
        {
          'kind': 'job',
          'ref': 'Job #2',
          'url': null,
          'excerpt':
              'Provider tiles are available as XYZ tiles up to zoom level 10.',
        },
      ],
    );
    _addKnowledge(
      project,
      kind: 'rule',
      status: 'proposed',
      title: 'Alerts must not wake people at night by default',
      body:
          'Push alerts are silent between 22:00 and 07:00 unless the person turns night alerts on. Severe storm '
          'warnings are the only exception.',
      createdBy: agent,
      minutesAgo: 70,
      tags: ['alerts', 'notifications'],
      confidence: 0.55,
      sources: [
        {'kind': 'job', 'ref': 'Job #3', 'url': null, 'excerpt': null},
      ],
    );
    _addKnowledge(
      project,
      kind: 'fact',
      status: 'proposed',
      title: 'The 7-day forecast screen caches per place',
      body: 'The forecast screen keeps one cache entry per saved place, not one for the whole app.',
      createdBy: _knowledgeActor('agent', 'Agent (job #4)'),
      minutesAgo: 25,
      tags: ['cache'],
      sources: [
        {
          'kind': 'repo_file',
          'ref': 'lib/forecast/cache.dart:41',
          'url': null,
          'excerpt': null,
        },
      ],
    );
    void edge(_Json from, _Json to, String kind) => _knowledgeEdges.add((
      from: _text(from, 'id'),
      to: _text(to, 'id'),
      kind: kind,
    ));
    edge(offline, alerts, 'justifies');
    edge(alerts, offline, 'depends_on');
    edge(units, mira, 'concerns');
    edge(radar, offline, 'similar_to');

    // Stage 2: requirements with their traces, a contradiction, an outdated fact.
    void link(_Json entry, String kind, String ref, String? excerpt) {
      (entry['sources']! as List<Object?>).add({
        'id': _id(),
        'kind': kind,
        'ref': ref,
        'url': null,
        'excerpt': excerpt,
      });
      entry['sourceCount'] = (entry['sources']! as List<Object?>).length;
    }

    link(offline, 'job', 'Job #2', 'Offline cache for forecasts');
    link(offline, 'pull_request', '#42', 'Cache forecasts on the device');
    link(offline, 'test', 'test/forecast_cache_test.dart', null);
    link(alerts, 'job', 'Job #3', 'Storm alerts with the offline forecast');
    link(alerts, 'pull_request', '#43', 'Open alerts with the cached forecast');
    final readable = _addKnowledge(
      project,
      kind: 'requirement',
      status: 'approved',
      title: 'Forecasts must be readable without a network',
      body: 'The last forecast of every saved place stays readable when the device is offline.',
      createdBy: me,
      minutesAgo: 60 * 24 * 10,
      tags: ['offline', 'cache'],
      sources: [
        {
          'kind': 'plan',
          'ref': 'Plan: Release 2.0',
          'url': null,
          'excerpt': null,
        },
      ],
    );
    link(readable, 'job', 'Job #2', 'Offline cache for forecasts');
    link(readable, 'pull_request', '#42', 'Cache forecasts on the device');
    link(readable, 'test', 'test/forecast_cache_test.dart', null);
    final perPlace = _addKnowledge(
      project,
      kind: 'requirement',
      status: 'approved',
      title: 'The forecast screen shows seven days per saved place',
      body: 'Each saved place has its own 7-day forecast with a temperature chart.',
      createdBy: me,
      minutesAgo: 60 * 24 * 7,
      tags: ['forecast'],
      sources: [
        {
          'kind': 'plan',
          'ref': 'Plan: Release 2.0',
          'url': null,
          'excerpt': null,
        },
      ],
    );
    link(perPlace, 'job', 'Job #1', 'Build the 7-day forecast screen');
    link(perPlace, 'pull_request', '#41', 'Forecast screen with chart');
    _addKnowledge(
      project,
      kind: 'requirement',
      status: 'approved',
      title: 'People can add a home-screen widget with the current weather',
      body: 'A small widget shows the current temperature and the weather symbol of the first saved place.',
      createdBy: me,
      minutesAgo: 60 * 24 * 3,
      tags: ['widget'],
    );
    final muteRequirement = _addKnowledge(
      project,
      kind: 'requirement',
      status: 'approved',
      title: 'Alerts can be muted per place',
      body: 'Each saved place has its own switch for weather alerts.',
      createdBy: me,
      minutesAgo: 60 * 24 * 2,
      tags: ['alerts'],
    );
    final pushNow = _addKnowledge(
      project,
      kind: 'decision',
      status: 'approved',
      title: 'Push alerts are sent as soon as they arrive',
      body: 'Alerts are delivered immediately, at any time of day.',
      createdBy: me,
      minutesAgo: 60 * 24 * 60,
      tags: ['alerts', 'notifications'],
    );
    _addKnowledge(
      project,
      kind: 'fact',
      status: 'approved',
      title: 'The app supports Android 8 and newer',
      body: 'Older Android versions are not supported; the store listing says so.',
      createdBy: me,
      minutesAgo: 60 * 24 * 130,
      tags: ['platform'],
    );
    final cachePerPlace = _knowledge[project]!.firstWhere(
      (entry) => entry['title'] == 'The 7-day forecast screen caches per place',
    );
    final provider = _knowledge[project]!.firstWhere(
      (entry) => entry['title'] == 'The weather data comes from one provider',
    );
    final nightRule = _knowledge[project]!.firstWhere(
      (entry) =>
          entry['title'] == 'Alerts must not wake people at night by default',
    );
    final brandVoice = _knowledge[project]!.firstWhere(
      (entry) => entry['title'] == 'Brand voice: short, friendly, no jargon',
    );
    edge(offline, readable, 'implements');
    edge(nightRule, pushNow, 'contradicts');
    edge(nightRule, alerts, 'concerns');
    edge(pushNow, alerts, 'concerns');
    edge(muteRequirement, alerts, 'depends_on');
    edge(cachePerPlace, perPlace, 'implements');
    edge(provider, perPlace, 'concerns');
    edge(brandVoice, mira, 'concerns');
    edge(units, brandVoice, 'depends_on');
  }

  _Json? _knowledgeEntry(String project, String id) =>
      (_knowledge[project] ?? const <_Json>[])
          .where((entry) => entry['id'] == id)
          .firstOrNull;

  _Json _listKnowledge(String project, Map<String, String> query) {
    final text = (query['q'] ?? '').toLowerCase();
    final kind = query['kind'];
    final status = query['status'];
    final scope = query['scope'] ?? 'all';
    final limit = int.tryParse(query['limit'] ?? '') ?? 30;
    final offset = int.tryParse(query['offset'] ?? '') ?? 0;
    final matches = [
      for (final entry in _knowledge[project] ?? const <_Json>[])
        if ((kind == null || entry['kind'] == kind) &&
            (status == null || entry['status'] == status) &&
            (scope == 'all' ||
                (scope == 'own' && entry['scope'] == 'project') ||
                scope == entry['scope']) &&
            (text.isEmpty ||
                '${entry['title']} ${entry['body']} ${(entry['tags']! as List<Object?>).join(' ')}'
                    .toLowerCase()
                    .contains(text)))
          entry,
    ]..sort((a, b) => _text(b, 'updatedAt').compareTo(_text(a, 'updatedAt')));
    final page = matches.skip(offset).take(limit).toList();
    return {
      'entries': [for (final entry in page) _knowledgeListShape(entry)],
      'total': matches.length,
      'limit': limit,
      'offset': offset,
    };
  }

  _Json _knowledgeListShape(_Json entry) => {
    for (final MapEntry(:key, :value) in entry.entries)
      if (key != 'sources' && key != 'history') key: value,
  };

  _Json _knowledgeDetail(String project, String id) {
    final entry = _knowledgeEntry(project, id);
    if (entry == null) {
      throw const _NotFound();
    }
    _Json end(({String from, String to, String kind}) edge, String otherId) {
      final other = _knowledgeEntry(project, otherId);
      return {
        'edgeId': _id(),
        'kind': edge.kind,
        'entryId': otherId,
        'title': other?['title'] ?? '',
        'entryKind': other?['kind'] ?? 'concept',
        'entryStatus': other?['status'] ?? 'approved',
      };
    }

    return {
      ..._knowledgeListShape(entry),
      'sources': entry['sources'],
      'edgesOut': [
        for (final edge in _knowledgeEdges)
          if (edge.from == id) end(edge, edge.to),
      ],
      'edgesIn': [
        for (final edge in _knowledgeEdges)
          if (edge.to == id) end(edge, edge.from),
      ],
      'history': entry['history'],
    };
  }

  void _reviewKnowledge(
    String project,
    String id, {
    required bool approve,
    String? reason,
  }) {
    final entry = _knowledgeEntry(project, id);
    if (entry == null) {
      throw const _NotFound();
    }
    if (entry['status'] == 'proposed') {
      entry['status'] = approve ? 'approved' : 'rejected';
      entry['updatedAt'] = _time(0);
      (entry['history']! as List<Object?>).add({
        'id': _id(),
        'at': _time(0),
        'actor': _knowledgeActor('user', _text(user, 'displayName')),
        'action': approve ? 'approved' : 'rejected',
        'note': reason,
        'snapshot': null,
      });
    }
    _emit('knowledgeChanged', project, null);
  }

  _Json _bulkApproveKnowledge(String project, Object? request) {
    final ids = switch (request) {
      {'ids': final List<Object?> ids} => ids.whereType<String>().toList(),
      _ => throw const FormatException('ids'),
    };
    var approved = 0;
    var skipped = 0;
    for (final id in ids) {
      final entry = _knowledgeEntry(project, id);
      if (entry != null && entry['status'] == 'proposed') {
        approved++;
        _reviewKnowledge(project, id, approve: true);
      } else {
        skipped++;
      }
    }
    return {'approved': approved, 'skipped': skipped};
  }

  _Json _knowledgeFromMessage(String project, Object? request) {
    final (messageId, kind, title) = switch (request) {
      {'messageId': final String id} => (
        id,
        switch (request['kind']) {
          final String kind => kind,
          _ => 'fact',
        },
        switch (request['title']) {
          final String title when title.trim().isNotEmpty => title.trim(),
          _ => null,
        },
      ),
      _ => throw const FormatException('messageId'),
    };
    final message = _messages
        .where((message) => message['id'] == messageId)
        .firstOrNull;
    if (message == null) {
      throw const _NotFound();
    }
    final text = _text(message, 'body').trim();
    final firstLine = text.split('\n').first;
    final settings = _knowledgeSettingsOf(project);
    final trusted =
        (settings['trustedSources']! as List<Object?>).contains(
          'chat_message',
        ) &&
        message['kind'] == 'human';
    final entry = _addKnowledge(
      project,
      kind: kind,
      status: trusted ? 'approved' : 'proposed',
      title:
          title ??
          (firstLine.length > 120
              ? '${firstLine.substring(0, 117)}…'
              : firstLine),
      body: text,
      createdBy: _knowledgeActor('user', _text(user, 'displayName')),
      minutesAgo: 0,
      sources: [
        {
          'kind': 'chat_message',
          'ref': messageId,
          'url': null,
          'excerpt': text.length > 300 ? text.substring(0, 300) : text,
        },
      ],
    );
    _emit('knowledgeChanged', project, null);
    return _knowledgeListShape(entry);
  }

  // ------------------------------------------------------------------ Knowledge, stage 2

  /// Ids of the entries in a project that the graph, coverage and trace cover (everything it holds).
  List<_Json> _knowledgeOf(String project) =>
      _knowledge[project] ?? const <_Json>[];

  Iterable<({String from, String to, String kind, String id})> _edgesAmong(
    Set<String> ids,
  ) sync* {
    var index = 0;
    for (final edge in _knowledgeEdges) {
      index++;
      if (ids.contains(edge.from) && ids.contains(edge.to)) {
        yield (
          from: edge.from,
          to: edge.to,
          kind: edge.kind,
          id: 'de0000ed-0000-4000-8000-${index.toRadixString(16).padLeft(12, '0')}',
        );
      }
    }
  }

  List<_Json> _sourcesOf(_Json entry, String kind) => [
    for (final source in _list(entry['sources']))
      if (source is Map<String, Object?> && source['kind'] == kind) source,
  ];

  int _linked(_Json entry, String kind) => _sourcesOf(entry, kind).length;

  /// How far a requirement is: tested once a test is linked, implemented once a job or pull request is linked.
  String _coverageState(_Json entry) {
    if (_linked(entry, 'test') > 0) {
      return 'tested';
    }
    if (_linked(entry, 'job') > 0 || _linked(entry, 'pull_request') > 0) {
      return 'implemented';
    }
    return 'open';
  }

  _Json _knowledgeCoverage(String project) {
    final items = [
      for (final entry in _knowledgeOf(project))
        if (entry['kind'] == 'requirement' &&
            entry['status'] != 'rejected' &&
            entry['status'] != 'superseded')
          {
            'entryId': entry['id'],
            'title': entry['title'],
            'status': entry['status'],
            'state': _coverageState(entry),
            'jobs': _linked(entry, 'job'),
            'pullRequests': _linked(entry, 'pull_request'),
            'tests': _linked(entry, 'test'),
          },
    ];
    int count(String state) =>
        items.where((item) => item['state'] == state).length;
    return {
      'items': items,
      'counts': {
        'open': count('open'),
        'implemented': count('implemented'),
        'tested': count('tested'),
      },
    };
  }

  _Json _knowledgeGraph(String project, Map<String, String> query) {
    final kind = query['kind'];
    final status = query['status'];
    final staleDays = int.tryParse(query['staleDays'] ?? '') ?? 90;
    final entries = [
      for (final entry in _knowledgeOf(project))
        if ((kind == null || entry['kind'] == kind) &&
            (status == null
                ? const {
                    'proposed',
                    'approved',
                    'outdated',
                  }.contains(entry['status'])
                : entry['status'] == status))
          entry,
    ];
    final ids = {for (final entry in entries) _text(entry, 'id')};
    final edges = _edgesAmong(ids).toList();
    final degree = <String, int>{};
    for (final edge in edges) {
      degree[edge.from] = (degree[edge.from] ?? 0) + 1;
      degree[edge.to] = (degree[edge.to] ?? 0) + 1;
    }
    // Clusters: connected components, biggest first.
    final component = <String, int>{};
    final groups = <List<_Json>>[];
    for (final entry in entries) {
      final start = _text(entry, 'id');
      if (component.containsKey(start)) {
        continue;
      }
      final members = <_Json>[];
      final queue = [start];
      component[start] = -1;
      while (queue.isNotEmpty) {
        final current = queue.removeLast();
        members.add(entries.firstWhere((entry) => entry['id'] == current));
        for (final edge in edges) {
          final other = edge.from == current
              ? edge.to
              : edge.to == current
              ? edge.from
              : null;
          if (other != null && !component.containsKey(other)) {
            component[other] = -1;
            queue.add(other);
          }
        }
      }
      groups.add(members);
    }
    groups.sort((a, b) => b.length.compareTo(a.length));
    final clusters = <_Json>[];
    for (var index = 0; index < groups.length; index++) {
      final members = groups[index];
      final memberIds = {for (final member in members) _text(member, 'id')};
      for (final id in memberIds) {
        component[id] = index;
      }
      final inside = edges
          .where(
            (edge) =>
                memberIds.contains(edge.from) && memberIds.contains(edge.to),
          )
          .length;
      final possible = members.length * (members.length - 1) / 2;
      final tags = <String, int>{};
      for (final member in members) {
        for (final tag in _list(member['tags'])) {
          tags[tag! as String] = (tags[tag] ?? 0) + 1;
        }
      }
      final best = tags.entries.isEmpty
          ? null
          : (tags.entries.toList()..sort((a, b) => b.value.compareTo(a.value)))
                .first
                .key;
      clusters.add({
        'id': index,
        'size': members.length,
        'label': best ?? _text(members.first, 'title'),
        'density': possible == 0 ? 0 : (inside / possible).clamp(0, 1),
      });
    }
    final possibleAll = entries.length * (entries.length - 1) / 2;
    final nowUtc = DateTime.now().toUtc();
    int daysSince(_Json entry) =>
        nowUtc.difference(DateTime.parse(_text(entry, 'updatedAt'))).inDays;
    bool hasEdge(String id, String edgeKind) => edges.any(
      (edge) => edge.kind == edgeKind && (edge.from == id || edge.to == id),
    );
    final gaps = <_Json>[
      for (final entry in entries)
        if (entry['kind'] == 'requirement' && _coverageState(entry) == 'open')
          {'entryId': entry['id'], 'reason': 'requirement_not_implemented'}
        else if (entry['kind'] == 'decision' &&
            !hasEdge(_text(entry, 'id'), 'justifies'))
          {'entryId': entry['id'], 'reason': 'decision_not_justified'},
    ];
    final mira = entries
        .where((entry) => entry['title'] == 'Mira is the mascot of the app')
        .firstOrNull;
    final websiteId = _projects
        .where((item) => item['id'] != project)
        .map((item) => _text(item, 'id'))
        .firstOrNull;
    return {
      'nodes': [
        for (final entry in entries)
          {
            'id': entry['id'],
            'kind': entry['kind'],
            'status': entry['status'],
            'title': entry['title'],
            'scope': entry['scope'],
            'projectId': entry['projectId'],
            'degree': degree[entry['id']] ?? 0,
            'createdAt': entry['createdAt'],
            'updatedAt': entry['updatedAt'],
            'stale': daysSince(entry) >= staleDays,
            'clusterId': component[entry['id']] ?? 0,
          },
      ],
      'edges': [
        for (final edge in edges)
          {'id': edge.id, 'from': edge.from, 'to': edge.to, 'kind': edge.kind},
      ],
      'metrics': {
        'nodeCount': entries.length,
        'edgeCount': edges.length,
        'density': possibleAll == 0
            ? 0
            : (edges.length / possibleAll).clamp(0, 1),
        'clusters': clusters,
        'gaps': gaps,
        'contradictions': [
          for (final edge in edges)
            if (edge.kind == 'contradicts')
              {'edgeId': edge.id, 'fromId': edge.from, 'toId': edge.to},
        ],
        'stale': [
          for (final entry in entries)
            if (daysSince(entry) >= staleDays)
              {'entryId': entry['id'], 'days': daysSince(entry)},
        ],
        'bridges': [
          if (mira != null && websiteId != null)
            {
              'entryId': mira['id'],
              'projectIds': [project, websiteId],
              'reason': 'concept_in_projects',
            },
        ],
      },
      'truncated': false,
      'total': entries.length,
      'range': entries.isEmpty
          ? null
          : {
              'from': entries
                  .map((entry) => _text(entry, 'createdAt'))
                  .reduce((a, b) => a.compareTo(b) < 0 ? a : b),
              'to': entries
                  .map((entry) => _text(entry, 'createdAt'))
                  .reduce((a, b) => a.compareTo(b) > 0 ? a : b),
            },
      'projects': [
        for (final item in _projects) {'id': item['id'], 'name': item['name']},
      ],
    };
  }

  /// Requirement, decisions, plans, jobs, pull requests and tests around an entry (the entry and its neighbours).
  _Json _knowledgeTrace(String project, String id) {
    final entry = _knowledgeEntry(project, id);
    if (entry == null) {
      throw const _NotFound();
    }
    final group = <_Json>[entry];
    for (final edge in _knowledgeEdges) {
      final other = edge.from == id
          ? edge.to
          : edge.to == id
          ? edge.from
          : null;
      final neighbour = other == null ? null : _knowledgeEntry(project, other);
      if (neighbour != null && !group.contains(neighbour)) {
        group.add(neighbour);
      }
    }
    _Json item(String stage, _Json from, {_Json? source}) => {
      'stage': stage,
      'entryId': from['id'],
      'label': source == null
          ? from['title']
          : (source['excerpt'] ?? source['ref']),
      'ref': source == null || source['excerpt'] == null ? null : source['ref'],
      'url': null,
      'sourceKind': source?['kind'],
    };
    List<_Json> sources(String kind, String stage) {
      final seen = <String>{};
      return [
        for (final member in group)
          for (final source in _sourcesOf(member, kind))
            if (seen.add('${source['ref']}'))
              item(stage, member, source: source),
      ];
    }

    return {
      'entryId': id,
      'stages': [
        {
          'stage': 'requirement',
          'items': [
            for (final member in group)
              if (member['kind'] == 'requirement') item('requirement', member),
          ],
        },
        {
          'stage': 'decision',
          'items': [
            for (final member in group)
              if (member['kind'] == 'decision') item('decision', member),
          ],
        },
        {'stage': 'plan', 'items': sources('plan', 'plan')},
        {'stage': 'job', 'items': sources('job', 'job')},
        {
          'stage': 'pull_request',
          'items': sources('pull_request', 'pull_request'),
        },
        {'stage': 'test', 'items': sources('test', 'test')},
      ],
    };
  }

  /// Rules and decisions of other bases: the workspace's and those of the other demo projects.
  List<_Json> _starterSuggestions(String project) {
    final own = {for (final entry in _knowledgeOf(project)) entry['title']};
    final suggestions = <_Json>[];
    for (final MapEntry(key: other, value: entries) in _knowledge.entries) {
      if (other == project) {
        continue;
      }
      final origin = _projects
          .where((item) => item['id'] == other)
          .map((item) => _text(item, 'name'))
          .firstOrNull;
      for (final entry in entries) {
        final fits =
            const {'rule', 'decision'}.contains(entry['kind']) &&
            entry['status'] == 'approved' &&
            !own.contains(entry['title']);
        if (fits) {
          final workspace = entry['scope'] != 'project';
          suggestions.add({
            'entryId': entry['id'],
            'kind': entry['kind'],
            'title': entry['title'],
            'body': entry['body'],
            'tags': entry['tags'],
            'scope': entry['scope'],
            'origin': workspace ? 'Workspace' : (origin ?? 'Project'),
            'score': workspace ? 0.8 : 0.55,
          });
        }
      }
    }
    suggestions.sort(
      (a, b) => (b['score']! as double).compareTo(a['score']! as double),
    );
    return suggestions;
  }

  _Json _applyStarter(String project, Object? request) {
    final ids = switch (request) {
      {'entryIds': final List<Object?> ids} => ids.whereType<String>().toList(),
      _ => throw const FormatException('entryIds'),
    };
    if (ids.isEmpty || ids.length > 30) {
      throw const FormatException('entryIds');
    }
    var created = 0;
    var skipped = 0;
    for (final id in ids) {
      final source = [
        for (final entries in _knowledge.values)
          ...entries.where((entry) => entry['id'] == id),
      ].firstOrNull;
      if (source == null ||
          _knowledgeOf(project)
              .any((entry) => entry['title'] == source['title'])) {
        skipped++;
        continue;
      }
      _addKnowledge(
        project,
        kind: _text(source, 'kind'),
        status: 'approved',
        title: _text(source, 'title'),
        body: _text(source, 'body'),
        createdBy: _knowledgeActor('user', _text(user, 'displayName')),
        minutesAgo: 0,
        tags: [for (final tag in _list(source['tags'])) tag! as String],
        sources: [
          {
            'kind': 'manual',
            'ref': 'Copied from another base',
            'url': null,
            'excerpt': null,
          },
        ],
      );
      created++;
    }
    _emit('knowledgeChanged', project, null);
    return {'created': created, 'skipped': skipped};
  }

  /// The briefing job: a request in the main chat and a running job of the coordinator.
  _Json _startBriefing(String project) {
    final root = _message(
      project: project,
      kind: 'human',
      body: '@coordinator Explain this project from its knowledge in five minutes.',
      author: _text(user, 'displayName'),
    );
    final job = _addJob(
      project: project,
      root: root,
      agent: ('coordinator', 'Coordinator', 'App'),
      instruction: 'Explain this project from its knowledge in five minutes.',
      status: 'running',
      startedMinutesAgo: 0,
      coordinator: true,
      activity: 'Reading the knowledge of the project',
    );
    _emit('messageCreated', project, root);
    _emit('jobUpdated', project, null, job: job);
    return {'jobId': job['id'], 'jobNumber': job['number']};
  }

  /// The pending "Related knowledge" card of the demo chat: a request that fits knowledge from elsewhere.
  void _seedKnowledgeHints(String project) {
    final banner = _addKnowledge(
      project,
      kind: 'decision',
      status: 'approved',
      title: 'Banners can be dismissed and stay away for 24 hours',
      body: 'A dismissed banner does not come back for 24 hours. This keeps the start screen calm.',
      createdBy: _knowledgeActor('user', _text(user, 'displayName')),
      minutesAgo: 60 * 24 * 14,
      tags: ['ui'],
      scope: 'workspace',
    );
    final colour = _addKnowledge(
      project,
      kind: 'rule',
      status: 'approved',
      title: 'Warnings combine colour with an icon and a text',
      body: 'Never rely on colour alone: every warning has an icon and a short text, so it stays readable for everyone.',
      createdBy: _knowledgeActor('user', _text(user, 'displayName')),
      minutesAgo: 60 * 24 * 21,
      tags: ['ui', 'accessibility'],
      scope: 'workspace',
    );
    _message(
      project: project,
      kind: 'human',
      body: '@frontend Show a weather alert banner on the start screen.',
      minutesAgo: 4,
      author: _text(user, 'displayName'),
    );
    final hint = _message(
      project: project,
      kind: 'system',
      author: 'hello-orca',
      minutesAgo: 3,
      body:
          'Related knowledge: ${_text(colour, 'title')}; ${_text(banner, 'title')}. Apply it in this project too?',
    );
    _Json entryOf(_Json entry, String snippet) => {
      'entryId': entry['id'],
      'kind': entry['kind'],
      'title': entry['title'],
      'snippet': snippet,
      'scope': entry['scope'],
      'projectId': null,
      'origin': 'Workspace',
    };
    hint['knowledgeHint'] = {
      'id': _id(),
      'mode': 'ask',
      'stage': 'request',
      'status': 'pending',
      'entries': [
        entryOf(
          colour,
          'Never rely on colour alone: every warning has an icon and a short text.',
        ),
        entryOf(banner, 'A dismissed banner does not come back for 24 hours.'),
      ],
      'appliedEntryIds': <String>[],
      'answeredBy': null,
    };
  }

  http.StreamedResponse _answerHint(
    String project,
    String hintId,
    Object? request,
  ) {
    final choice = switch (request) {
      {'choice': final String choice}
          when const {'yes', 'no', 'never'}.contains(choice) =>
        choice,
      _ => throw const FormatException('choice'),
    };
    final message = _messages
        .where(
          (message) =>
              message['projectId'] == project &&
              (message['knowledgeHint'] as Map<String, Object?>?)?['id'] ==
                  hintId,
        )
        .firstOrNull;
    if (message == null) {
      throw const _NotFound();
    }
    final hint = message['knowledgeHint']! as Map<String, Object?>;
    if (hint['status'] != 'pending') {
      return _json({'message': 'This card has already been answered.'}, 409);
    }
    final applied = <String>[];
    if (choice == 'yes') {
      for (final entry in _list(hint['entries'])) {
        final source = _knowledgeEntry(
          project,
          (entry! as _Json)['entryId']! as String,
        );
        if (source != null) {
          final copy = _addKnowledge(
            project,
            kind: 'decision',
            status: 'approved',
            title: _text(source, 'title'),
            body: _text(source, 'body'),
            createdBy: _knowledgeActor('user', _text(user, 'displayName')),
            minutesAgo: 0,
            tags: [for (final tag in _list(source['tags'])) tag! as String],
          );
          applied.add(_text(copy, 'id'));
        }
      }
    } else if (choice == 'never') {
      final settings = _knowledgeSettingsOf(project);
      settings['suppressedEntryIds'] = [
        ..._list(settings['suppressedEntryIds']),
        for (final entry in _list(hint['entries']))
          (entry! as _Json)['entryId'],
      ];
    }
    hint
      ..['status'] = switch (choice) {
        'yes' => 'applied',
        'no' => 'declined',
        _ => 'never',
      }
      ..['appliedEntryIds'] = applied
      ..['answeredBy'] = _text(user, 'displayName');
    _emit('messageUpdated', project, message);
    if (applied.isNotEmpty) {
      _emit('knowledgeChanged', project, null);
    }
    return _json(hint);
  }

  /// A separate chat and a fork next to the main chat, as created in the web app.
  void _seedChats(String project) {
    final ideas = _id();
    _chats.add({
      'id': ideas,
      'projectId': project,
      'title': 'Ideas for 2.1',
      'createdByUserId': user['id'],
      'forkedFrom': null,
      'archived': false,
      'createdAt': _time(60 * 5),
      'lastMessageAt': _time(45),
    });
    _chats.add({
      'id': _id(),
      'projectId': project,
      'title': 'Release notes',
      'createdByUserId': user['id'],
      'forkedFrom': {'chatId': null, 'messageId': null},
      'archived': false,
      'createdAt': _time(60 * 30),
      'lastMessageAt': _time(60 * 28),
    });
    _message(
      project: project,
      kind: 'human',
      chat: ideas,
      minutesAgo: 50,
      body: 'What could we add after 2.0? Think about widgets and sharing.',
    );
    _message(
      project: project,
      kind: 'agent',
      author: 'Coordinator',
      chat: ideas,
      minutesAgo: 45,
      body:
          'Three ideas: a home screen widget with today\'s forecast, sharing a forecast as an image, '
          'and a rain radar. The widget is the smallest step; I can plan it when you are ready.',
    );
  }

  /// A job that submitted images for review: the card appears in its thread and in the main chat.
  void _seedReview(String project) {
    final root = _message(
      project: project,
      kind: 'human',
      body: '@frontend Draw Mira for the empty states.',
      minutesAgo: 18,
      author: _text(user, 'displayName'),
    );
    final job = _addJob(
      project: project,
      root: root,
      agent: ('frontend', 'Frontend', 'App'),
      instruction: 'Draw Mira for the empty states.',
      status: 'waiting_for_input',
      startedMinutesAgo: 17,
    );
    final reference = _references(project)
        .firstWhere((reference) => reference['slug'] == 'mira');
    final questionId = _id();
    for (final mirror in [false, true]) {
      _message(
        project: project,
        kind: 'agent',
        author: 'Frontend',
        thread: mirror ? null : _text(root, 'id'),
        job: _text(job, 'id'),
        minutesAgo: 4,
        body: 'Mira for the empty states: does she match the reference?',
        question: {
          'id': questionId,
          'status': 'pending',
          'answerMessageId': null,
          'options': const <Object?>[],
          'recommended': null,
          'choice': null,
          'answerText': null,
          'answeredBy': null,
          'threadId': root['id'],
          'mirror': mirror,
          'review': {
            'reference': {
              'slug': 'mira',
              'name': 'Mira',
              'images': reference['images'],
            },
            'images': [
              for (final file in _projectFiles.values)
                if (file.json['projectId'] == project &&
                    _text(file.json, 'path').startsWith('design/mira/'))
                  file.json,
            ],
            'verdicts': null,
          },
        },
      );
    }
  }

  static List<int> _zeros(int count) => List<int>.filled(count, 0);

  /// The demo project's references, grouped from the files under `references/<slug>/`.
  List<_Json> _references(String project) {
    final sheets = <String, _Json>{
      'mira': {
        'version': 1,
        'name': 'Mira',
        'kind': 'character',
        'description': 'The weather app\'s mascot: a small cloud with a friendly face. Appears on the start screen and in empty states.',
        'traits': [
          'Round white cloud, 1 px dark outline',
          'Two dots as eyes, small smile',
          'Never with rain unless the forecast says so',
        ],
        'palette': ['#ffffff', '#1e2a3a', '#7cc4f2'],
        'promptTemplate': 'Mira the cloud mascot, {mood}, on a plain background, flat illustration',
      },
      'house-style': {
        'version': 1,
        'name': 'House style',
        'kind': 'style',
        'description': 'Flat shapes, soft shadows, rounded corners.',
        'traits': ['Corner radius 12 px', 'Icons 2 px stroke'],
        'palette': ['#1e2a3a', '#7cc4f2', '#f5b84b'],
        'promptTemplate': '',
      },
    };
    return [
      for (final entry in sheets.entries)
        {
          'slug': entry.key,
          'sheet': entry.value,
          'problem': null,
          'images': [
            for (final file in _projectFiles.values)
              if (file.json['projectId'] == project &&
                  _miraFiles.contains(file.json['id']) &&
                  entry.key == 'mira')
                file.json,
          ],
          'files': const <_Json>[],
          'updatedAt': _time(30),
        },
    ];
  }

  /// Renames and moves like the server (the app checks the targets before): new paths, same IDs.
  _Json _moveFiles(String project, Object? body) {
    final moved = <String>{};
    for (final item in _list(switch (body) {
      {'items': final items} => items,
      _ => null,
    })) {
      for (final MapEntry(key: id, value: file) in _projectFiles.entries) {
        if (file.json['projectId'] != project) {
          continue;
        }
        final path = _text(file.json, 'path');
        switch (item) {
          case {'kind': 'file', 'fileId': final fileId, 'to': final String to}
              when fileId == id:
            file.json['path'] = to;
            moved.add(id);
          case {
                'kind': 'folder',
                'from': final String from,
                'to': final String to,
              }
              when path.startsWith('$from/'):
            file.json['path'] = '$to${path.substring(from.length)}';
            moved.add(id);
        }
      }
    }
    return {
      'movedFiles': moved.length,
      'updatedReferences': [
        if (moved.any(_miraFiles.contains)) {'slug': 'mira', 'name': 'Mira'},
      ],
    };
  }

  void _seedFiles(String project) {
    void add(
      String path,
      String mimeType,
      int minutesAgo,
      String author, {
      String? text,
      int? size,
    }) {
      final id = _id();
      final agent = author != _text(user, 'displayName');
      if (path.startsWith('design/icons/')) {
        _miraFiles.add(id);
      }
      _projectFiles[id] = (
        json: {
          'id': id,
          'projectId': project,
          'path': path,
          'mimeType': mimeType,
          'sizeBytes':
              size ?? (text == null ? 18836 : utf8.encode(text).length),
          'sha256': 'a' * 64,
          'updatedBy': agent
              ? {'kind': 'agent', 'jobId': null, 'jobNumber': 3, 'name': author}
              : {'kind': 'user', 'userId': user['id'], 'name': author},
          'createdAt': _time(minutesAgo),
          'updatedAt': _time(minutesAgo),
        },
        text: text,
      );
    }

    add('design/forecast-screen.png', 'image/png', 12, 'Frontend');
    add('design/icons/storm.png', 'image/png', 65, 'Frontend');
    add('design/icons/sun.png', 'image/png', 66, 'Frontend');
    add('design/mira/empty-list.png', 'image/png', 5, 'Frontend');
    add('design/mira/offline.png', 'image/png', 5, 'Frontend');
    add(
      'board/2026-12-16/sketch.png',
      'image/png',
      90,
      _text(user, 'displayName'),
    );
    add(
      'docs/release-2.0.md',
      'text/markdown',
      176,
      'Coordinator',
      text: '# Release 2.0\n\n1. Offline cache (Backend)\n2. 7-day forecast (Frontend)\n3. Weather alerts, after the cache\n',
    );
    add(
      'reports/test-results.json',
      'application/json',
      118,
      'Backend',
      text: '{\n  "passed": 48,\n  "failed": 0,\n  "durationSeconds": 31\n}\n',
    );
    add(
      'reports/coverage.pdf',
      'application/pdf',
      117,
      'Backend',
      size: 284113,
    );
  }

  /// The boards of a project; the first one is created on demand like on the server.
  /// Suggestions for `@ref:`, `@board:`, `@job:`, `@file:` like the server.
  List<_Json> _contextCandidates(String project) => [
    for (final reference in _references(project))
      if (reference['sheet'] case final _Json sheet)
        {
          'kind': 'ref',
          'key': reference['slug'],
          'label': sheet['name'],
          'detail': sheet['kind'],
          'referenceKind': sheet['kind'],
          'elementCount': null,
          'jobStatus': null,
        },
    for (final board in _boardsOf(project))
      {
        'kind': 'board',
        'key': _text(
          board,
          'name',
        ).toLowerCase().replaceAll(RegExp('[^a-z0-9]+'), '-'),
        'label': board['name'],
        'detail': null,
        'referenceKind': null,
        'elementCount': (_board[_text(board, 'id')] ?? const <_Json>[]).length,
        'jobStatus': null,
      },
    for (final job in _jobs.values.toList().reversed)
      if (job['projectId'] == project)
        {
          'kind': 'job',
          'key': '${job['number']}',
          'label': _text(job, 'instruction').split('\n').first,
          'detail': '@${job['agentHandle']}',
          'referenceKind': null,
          'elementCount': null,
          'jobStatus': job['status'],
        },
    for (final reference in _references(project))
      if (reference['images'] case final List<Object?> images)
        for (final image in images)
          if (image case {'path': final String path})
            {
              'kind': 'file',
              'key': path,
              'label': path.split('/').last,
              'detail': null,
              'referenceKind': null,
              'elementCount': null,
              'jobStatus': null,
            },
  ];

  List<_Json> _boardsOf(String project) => _boards.putIfAbsent(project, () {
    final id = _id();
    _board.putIfAbsent(id, () => <_Json>[]);
    return [
      <String, Object?>{'id': id, 'name': 'Board', 'createdAt': _time(120)},
    ];
  });

  _Json _boardSummary(_Json board) {
    final elements = _board[_text(board, 'id')] ?? const <_Json>[];
    return {
      'id': board['id'],
      'name': board['name'],
      'elementCount': elements.length,
      'version': _boardVersion(_text(board, 'id')),
      'createdAt': board['createdAt'],
      'updatedAt': board['createdAt'],
    };
  }

  int _boardVersion(String board) =>
      (_board[board]?.length ?? 0) + (_boardEdits[board] ?? 0);

  /// Applies board operations in memory like the server (`BoardOpsResponse`).
  _Json _applyBoardOps(String board, Object? body) {
    final elements = _board[board] ?? (throw const _NotFound());
    final ops = switch (body) {
      {'ops': final List<Object?> ops} => ops,
      _ => const <Object?>[],
    };
    final by = {
      'kind': 'user',
      'userId': user['id'],
      'name': user['displayName'],
    };
    final now = DateTime.now().toUtc().toIso8601String();
    final changed = <String, _Json>{};
    final deleted = <String>[];
    _Json? find(Object? id) =>
        elements.where((element) => element['id'] == id).firstOrNull;
    for (final op in ops) {
      switch (op) {
        case {'op': 'create', 'element': final _Json data}:
          final element = <String, Object?>{
            'id': op['id'] ?? _id(),
            'z': elements.length,
            'data': {...data},
            'createdBy': by,
            'updatedBy': by,
            'createdAt': now,
            'updatedAt': now,
          };
          elements.add(element);
          changed[_text(element, 'id')] = element;
        case {
          'op': 'update',
          'id': final String id,
          'patch': final _Json patch,
        }:
          final element = find(id);
          if (element != null) {
            final data = {...(element['data']! as _Json)};
            for (final MapEntry(:key, :value) in patch.entries) {
              if (key == 'z') {
                element['z'] = value == 'front' ? elements.length + 1 : -1;
              } else {
                data[key] = value;
              }
            }
            element['data'] = data;
            element['updatedAt'] = now;
            changed[id] = element;
          }
        case {'op': 'delete', 'id': final String id}:
          elements.removeWhere((element) => element['id'] == id);
          changed.remove(id);
          deleted.add(id);
        case {'op': 'reply', 'id': final String id, 'text': final String text}:
          final element = find(id);
          if (element != null) {
            final data = {...(element['data']! as _Json)};
            data['replies'] = [
              ...?(data['replies'] as List<Object?>?),
              {'id': _id(), 'author': by, 'text': text, 'createdAt': now},
            ];
            element['data'] = data;
            changed[id] = element;
          }
      }
      _boardEdits[board] = (_boardEdits[board] ?? 0) + 1;
    }
    // Creates also grew the list; keep the version growing by one per operation.
    _boardEdits[board] =
        (_boardEdits[board] ?? 0) -
        ops.whereType<_Json>().where((op) => op['op'] == 'create').length +
        ops.whereType<_Json>().where((op) => op['op'] == 'delete').length;
    return {
      'version': _boardVersion(board),
      'elements': changed.values.toList(),
      'deleted': deleted,
    };
  }

  void _seedBoard(String project) {
    var z = 0;
    _Json element(_Json data, {String? author}) {
      final name = author ?? _text(user, 'displayName');
      final by = name == _text(user, 'displayName')
          ? {'kind': 'user', 'userId': user['id'], 'name': name}
          : {'kind': 'agent', 'jobId': null, 'jobNumber': 1, 'name': name};
      return {
        'id': _id(),
        'z': z++,
        'data': data,
        'createdBy': by,
        'updatedBy': by,
        'createdAt': _time(100 - z),
        'updatedAt': _time(100 - z),
      };
    }

    final imageId = _projectFiles.entries
        .firstWhere(
          (entry) => entry.value.json['path'] == 'design/forecast-screen.png',
        )
        .key;
    final main = _text(_boardsOf(project).first, 'id');
    _boardsOf(project).add(<String, Object?>{
      'id': _id(),
      'name': 'Characters',
      'createdAt': _time(90),
    });
    _board[_text(_boardsOf(project).last, 'id')] = <_Json>[];
    _board[main] = [
      element({
        'kind': 'text',
        'x': 0,
        'y': 0,
        'w': null,
        'text': 'Release 2.0',
        'fontSize': 40,
        'color': '#1e1e1e',
      }),
      element({
        'kind': 'note',
        'x': 0,
        'y': 90,
        'w': 200,
        'h': 140,
        'text': 'Offline cache\nforecasts for 24 h',
        'color': '#d3f9d8',
      }),
      element({
        'kind': 'note',
        'x': 260,
        'y': 90,
        'w': 200,
        'h': 140,
        'text': '7-day forecast\nwith temperature chart',
        'color': '#fff3bf',
      }),
      element({
        'kind': 'note',
        'x': 520,
        'y': 90,
        'w': 200,
        'h': 140,
        'text': 'Storm alerts\nafter the cache',
        'color': '#ffd8a8',
      }),
      element({
        'kind': 'shape',
        'shape': 'arrow',
        'x': 200,
        'y': 250,
        'w': 330,
        'h': 0,
        'color': '#e03131',
        'fill': null,
        'size': 3,
      }),
      element({
        'kind': 'text',
        'x': 260,
        'y': 262,
        'w': 220,
        'text': 'alerts need the cache',
        'fontSize': 18,
        'color': '#e03131',
      }),
      element({
        'kind': 'image',
        'x': 260,
        'y': 320,
        'w': 200,
        'h': 300,
        'fileId': imageId,
        'path': 'design/forecast-screen.png',
      }, author: 'Frontend'),
      element({
        'kind': 'shape',
        'shape': 'ellipse',
        'x': 520,
        'y': 330,
        'w': 200,
        'h': 120,
        'color': '#1572a1',
        'fill': '#d0ebff',
        'size': 2,
      }),
      element({
        'kind': 'text',
        'x': 548,
        'y': 372,
        'w': 150,
        'text': 'Widget in 2.1?',
        'fontSize': 20,
        'color': '#1572a1',
      }),
      element({
        'kind': 'stroke',
        'x': 0,
        'y': 330,
        'points': [
          for (var i = 0; i <= 24; i++) [i * 9.0, 40 + 30 * math.sin(i / 3.5)],
        ],
        'color': '#2f9e44',
        'size': 4,
      }),
      element({
        'kind': 'text',
        'x': 0,
        'y': 420,
        'w': 210,
        'text': 'Temperature curve, rough idea',
        'fontSize': 16,
        'color': '#868e96',
      }),
      element({
        'kind': 'comment',
        'x': 470,
        'y': 330,
        'text': 'Can the chart show rain as bars too?',
        'resolved': false,
        'replies': [
          {
            'id': _id(),
            'author': {
              'kind': 'agent',
              'jobId': null,
              'jobNumber': 3,
              'name': 'Frontend',
            },
            'text': 'Yes, I will add bars on a second axis.',
            'createdAt': _time(20),
          },
        ],
      }),
    ];
  }

  // ------------------------------------------------------------------ Knowledge, stage 3 (connectors)

  /// Sources per project (`ConnectorSource`), their runs and the stored documents (detail shape).
  final Map<String, List<_Json>> _sources = <String, List<_Json>>{};
  final Map<String, List<_Json>> _syncRuns = <String, List<_Json>>{};
  final Map<String, List<_Json>> _documents = <String, List<_Json>>{};
  final Map<String, _Json> _maintenance = <String, _Json>{};

  _Json _syncRun(
    _Json source, {
    required int minutesAgo,
    required String status,
    String trigger = 'manual',
    int seen = 0,
    int created = 0,
    int changed = 0,
    int unchanged = 0,
    int removed = 0,
    bool truncated = false,
    String? error,
    int? extractionJob,
    String? extractionSkipped,
  }) {
    final active = status == 'running' || status == 'queued';
    final run = <String, Object?>{
      'id': _id(),
      'sourceId': source['id'],
      'trigger': trigger,
      'mode': 'sync',
      'status': status,
      'hostId': source['hostId'],
      'hostName': source['hostName'],
      'startedAt': status == 'queued' ? null : _time(minutesAgo),
      'finishedAt': active ? null : _time(math.max(0, minutesAgo - 2)),
      'createdAt': _time(minutesAgo),
      'seen': seen,
      'created': created,
      'changed': changed,
      'unchanged': unchanged,
      'removed': removed,
      'truncated': truncated,
      'error': error,
      'extractionJobId': extractionJob == null ? null : _id(),
      'extractionJobNumber': extractionJob,
      'extractionSkipped': extractionSkipped,
    };
    (_syncRuns[_text(source, 'id')] ??= <_Json>[]).insert(0, run);
    source['lastSync'] = run;
    return run;
  }

  _Json _addSource(
    String project, {
    required String connectorId,
    required String connectorName,
    required String name,
    required _Json settings,
    required List<String> secretKeys,
    required String? hostName,
    required _Json? schedule,
    required int documents,
    required int pending,
    required int jobsToday,
    required int charsToday,
    int syncsTotal = 12,
    int maxJobs = 3,
    int maxDocuments = 200,
    bool enabled = true,
    bool webhook = false,
  }) {
    final id = _id();
    final source = <String, Object?>{
      'id': id,
      'projectId': project,
      'connectorId': connectorId,
      'connectorName': connectorName,
      'name': name,
      'settings': settings,
      'secretKeys': secretKeys,
      'hostId': hostName == null ? null : _hostId,
      'hostName': hostName,
      'schedule': schedule,
      'timezone': 'Europe/Zurich',
      'nextSyncAt': schedule == null ? null : _time(-60 * 5),
      'enabled': enabled,
      'networkMode': 'allowlist',
      'limits': {
        'maxDocumentsPerSync': maxDocuments,
        'maxExtractionJobsPerDay': maxJobs,
        'maxCharsPerDay': 200000,
      },
      'counters': {
        'day': _time(0).substring(0, 10),
        'extractionJobsToday': jobsToday,
        'charsToday': charsToday,
        'documents': documents,
        'pendingExtraction': pending,
        'syncsTotal': syncsTotal,
        'extractionJobsTotal': syncsTotal * 2,
      },
      'extractionAgentId': null,
      'extractionAgentHandle': 'coordinator',
      'webhookEnabled': webhook,
      'webhookPath': '/api/knowledge/sources/$id/webhook',
      'lastSync': null,
      'createdAt': _time(60 * 24 * 30),
      'updatedAt': _time(60),
    };
    (_sources[project] ??= <_Json>[]).add(source);
    return source;
  }

  _Json _addDocument(
    _Json source, {
    required String externalId,
    required String title,
    required String url,
    required String state,
    required String content,
    required int minutesAgo,
    String mime = 'text/markdown',
    List<String> labels = const [],
    Map<String, String> extra = const {},
    List<_Json> links = const [],
  }) {
    final document = <String, Object?>{
      'id': _id(),
      'sourceId': source['id'],
      'sourceName': source['name'],
      'externalId': externalId,
      'title': title,
      'url': url,
      'mime': mime,
      'sourceUpdatedAt': _time(minutesAgo + 30),
      'changedAt': _time(minutesAgo),
      'chars': content.length * 6,
      'state': state,
      'snippet': null,
      'content': content,
      'metadata': {
        'links': links,
        'labels': labels,
        'requirementHint': false,
        'extra': extra,
      },
      'chunkCount': 1 + content.length ~/ 800,
      'extractedAt': state == 'extracted' ? _time(minutesAgo - 5) : null,
    };
    (_documents[_text(source, 'projectId')] ??= <_Json>[]).add(document);
    return document;
  }

  /// Sources, runs, documents and maintenance of the demo project, a flagged entry and the entries that come from documents.
  void _seedConnectors(String project) {
    final confluence = _addSource(
      project,
      connectorId: 'confluence',
      connectorName: 'Confluence',
      name: 'Product space WEATHER',
      settings: {'baseUrl': 'https://wiki.example.com', 'spaceKeys': 'WEATHER'},
      secretKeys: ['apiToken'],
      hostName: 'Build laptop',
      schedule: {'kind': 'interval', 'minutes': 1440},
      documents: 42,
      pending: 5,
      jobsToday: 2,
      charsToday: 148200,
      syncsTotal: 18,
    );
    final jira = _addSource(
      project,
      connectorId: 'jira',
      connectorName: 'Jira',
      name: 'Requirements WEA',
      settings: {
        'baseUrl': 'https://example.atlassian.net',
        'jql': 'project = WEA AND type in (Story, Requirement)',
      },
      secretKeys: ['apiToken'],
      hostName: 'Build laptop',
      schedule: {'kind': 'cron', 'expression': '0 6 * * 1-5'},
      documents: 128,
      pending: 24,
      jobsToday: 3,
      charsToday: 61000,
      syncsTotal: 40,
      webhook: true,
    );
    final website = _addSource(
      project,
      connectorId: 'website',
      connectorName: 'Website',
      name: 'Weather provider docs',
      settings: {'urls': 'https://docs.weather-provider.example/api'},
      secretKeys: const [],
      hostName: null,
      schedule: {'kind': 'interval', 'minutes': 10080},
      documents: 17,
      pending: 0,
      jobsToday: 0,
      charsToday: 0,
      syncsTotal: 6,
      maxDocuments: 50,
    );
    final obsidian = _addSource(
      project,
      connectorId: 'obsidian',
      connectorName: 'Obsidian',
      name: 'Team notes vault',
      settings: {'vaultPath': '/home/demo/vaults/weather-team'},
      secretKeys: const [],
      hostName: 'Build laptop',
      schedule: null,
      documents: 64,
      pending: 0,
      jobsToday: 1,
      charsToday: 22800,
      syncsTotal: 9,
    );

    for (final (connectorId, connectorName, name, settings, documents) in [
      (
        'sharepoint',
        'SharePoint',
        'Marketing site',
        {'siteUrls': 'https://example.sharepoint.com/sites/marketing'},
        31,
      ),
      ('notion', 'Notion', 'Product handbook', <String, String>{}, 23),
      (
        'google-drive',
        'Google Drive',
        'Shared folder Weather',
        {'folderIds': 'demo-folder'},
        12,
      ),
    ]) {
      final source = _addSource(
        project,
        connectorId: connectorId,
        connectorName: connectorName,
        name: name,
        settings: settings,
        secretKeys: const [],
        hostName: 'Build laptop',
        schedule: {'kind': 'interval', 'minutes': 1440},
        documents: documents,
        pending: 0,
        jobsToday: 0,
        charsToday: 0,
      );
      _syncRun(
        source,
        minutesAgo: 60 * 5,
        status: 'succeeded',
        trigger: 'schedule',
        seen: documents,
        unchanged: documents,
      );
    }

    // Runs, oldest first (each run is inserted at the top).
    for (final (minutesAgo, created, changed, unchanged) in [
      (60 * 24 * 6 + 20, 4, 1, 33),
      (60 * 24 * 4 + 20, 0, 2, 38),
      (60 * 24 * 3 + 20, 1, 0, 41),
      (60 * 24 * 2 + 20, 0, 1, 41),
      (60 * 24 + 20, 0, 0, 42),
    ]) {
      _syncRun(
        confluence,
        minutesAgo: minutesAgo,
        status: 'succeeded',
        trigger: 'schedule',
        seen: 42,
        created: created,
        changed: changed,
        unchanged: unchanged,
        extractionJob: created + changed > 0 ? 3 : null,
        extractionSkipped: created + changed > 0 ? null : 'nothing new',
      );
    }
    _syncRun(
      confluence,
      minutesAgo: 35,
      status: 'succeeded',
      seen: 42,
      created: 2,
      changed: 3,
      unchanged: 37,
      extractionJob: 7,
    );
    _syncRun(
      jira,
      minutesAgo: 60 * 24 + 180,
      status: 'succeeded',
      trigger: 'schedule',
      seen: 126,
      created: 3,
      changed: 4,
      unchanged: 119,
      extractionJob: 5,
    );
    _syncRun(
      jira,
      minutesAgo: 180,
      status: 'succeeded',
      trigger: 'webhook',
      seen: 128,
      created: 2,
      changed: 9,
      unchanged: 117,
      extractionSkipped: 'daily limit of 3 extraction jobs reached',
    );
    _syncRun(
      website,
      minutesAgo: 60 * 24 * 8,
      status: 'succeeded',
      trigger: 'schedule',
      seen: 17,
      created: 1,
      unchanged: 16,
      extractionJob: 2,
    );
    _syncRun(
      website,
      minutesAgo: 60 * 26,
      status: 'failed',
      trigger: 'schedule',
      error: 'docs.weather-provider.example answered with HTTP 503.',
    );
    _syncRun(
      obsidian,
      minutesAgo: 60 * 24 * 5,
      status: 'succeeded',
      seen: 61,
      created: 3,
      unchanged: 58,
      extractionJob: 4,
    );
    _syncRun(
      obsidian,
      minutesAgo: 60 * 24 * 2,
      status: 'succeeded',
      seen: 64,
      created: 3,
      changed: 2,
      unchanged: 59,
      truncated: false,
      extractionJob: 6,
    );

    // Documents of the Confluence space.
    String page(String id, String title) =>
        'https://wiki.example.com/spaces/WEATHER/pages/$id/${title.replaceAll(' ', '+')}';
    final offlineDoc = _addDocument(
      confluence,
      externalId: '10234',
      title: 'Offline mode concept',
      url: page('10234', 'Offline mode concept'),
      state: 'extracted',
      minutesAgo: 35,
      labels: ['offline', 'release-2'],
      extra: {'space': 'WEATHER', 'author': 'Mira Keller', 'version': '14'},
      links: [
        {
          'kind': 'page',
          'target': 'Alert rules for storm warnings',
          'title': 'Alert rules for storm warnings',
          'url': page('10311', 'Alert rules for storm warnings'),
        },
      ],
      content:
          '# Offline mode concept\n\n'
          'Hikers use the app in places without coverage, so the app has to show something useful without a network.\n\n'
          '## What is cached\n\n'
          '- The last forecast of every saved place, **3 days of hourly data**.\n'
          '- The rain radar picture of the last visit.\n'
          '- Weather alerts are **not** cached, they always need a connection.\n\n'
          '## When the cache is outdated\n\n'
          'After 6 hours the cached forecast is marked as outdated. The app still shows it, with the age next to the '
          'temperature.\n\n'
          '| Data | Cached | Outdated after |\n|---|---|---|\n| Forecast | yes | 6 hours |\n| Radar | last picture | 1 hour |\n'
          '| Alerts | no | - |\n\n'
          'See also: [Alert rules for storm warnings](${page('10311', 'Alert rules for storm warnings')}).\n',
    );
    final alertsDoc = _addDocument(
      confluence,
      externalId: '10311',
      title: 'Alert rules for storm warnings',
      url: page('10311', 'Alert rules for storm warnings'),
      state: 'extracted',
      minutesAgo: 60 * 5,
      labels: ['alerts'],
      extra: {'space': 'WEATHER', 'author': 'Jonas Frei', 'version': '6'},
      content:
          '# Alert rules for storm warnings\n\n'
          'Storm warnings are sent per **region**, not per saved place. A region is a canton or a federal state.\n\n'
          '1. The provider sends a warning level from 1 to 5.\n'
          '2. From level 3 the app sends a push alert.\n'
          '3. Level 5 ignores the night mute.\n',
    );
    final providerDoc = _addDocument(
      confluence,
      externalId: '10402',
      title: 'Data providers',
      url: page('10402', 'Data providers'),
      state: 'changed',
      minutesAgo: 60 * 24 * 3,
      labels: ['api'],
      extra: {'space': 'WEATHER', 'author': 'Mira Keller', 'version': '9'},
      content:
          '# Data providers\n\n'
          'Since March the forecasts come from **two providers**: the main provider and a regional provider for the Alps. '
          'If the main provider is not reachable, the app switches to the regional one.\n\n'
          '| Provider | Used for | Fallback |\n|---|---|---|\n| Main | forecast, radar | regional |\n'
          '| Regional | Alps forecast | main |\n',
    );
    _addDocument(
      confluence,
      externalId: '10455',
      title: 'Release 2.0 plan',
      url: page('10455', 'Release 2.0 plan'),
      state: 'new',
      minutesAgo: 60 * 3,
      labels: ['release-2'],
      extra: {'space': 'WEATHER', 'author': 'Jonas Frei', 'version': '2'},
      content:
          '# Release 2.0 plan\n\n'
          'Milestones:\n\n'
          '- **Week 1:** offline cache\n- **Week 2:** 7-day forecast with temperature chart\n'
          '- **Week 3:** storm alerts\n\nOpen question: widget in 2.1?\n',
    );
    _addDocument(
      confluence,
      externalId: '10498',
      title: 'Brand voice guide',
      url: page('10498', 'Brand voice guide'),
      state: 'extracted',
      minutesAgo: 60 * 24 * 9,
      labels: ['brand'],
      extra: {'space': 'WEATHER', 'author': 'Mira Keller', 'version': '4'},
      content: '# Brand voice guide\n\nShort, friendly, no jargon. No exclamation marks. Mira the mascot speaks in the first person.\n',
    );
    _addDocument(
      confluence,
      externalId: '10120',
      title: 'Onboarding checklist (old)',
      url: page('10120', 'Onboarding checklist (old)'),
      state: 'removed',
      minutesAgo: 60 * 24 * 12,
      labels: ['archive'],
      content:
          '# Onboarding checklist\n\nThis page was removed in Confluence.\n',
    );
    _addDocument(
      jira,
      externalId: 'WEA-142',
      title: 'WEA-142 Mute alerts for one place',
      url: 'https://example.atlassian.net/browse/WEA-142',
      state: 'new',
      minutesAgo: 180,
      mime: 'text/plain',
      labels: ['alerts', 'story'],
      extra: {
        'status': 'In Progress',
        'type': 'Story',
        'assignee': 'Jonas Frei',
      },
      content:
          'As a hiker I can mute alerts for one saved place, so that I am not bothered while I am at home.\n\n'
          'Acceptance criteria:\n- The mute can be limited in time (1 day, 1 week, forever).\n'
          '- Level 5 warnings still come through.\n',
    );
    _addDocument(
      jira,
      externalId: 'WEA-98',
      title: 'WEA-98 Rain radar on the forecast screen',
      url: 'https://example.atlassian.net/browse/WEA-98',
      state: 'extracted',
      minutesAgo: 60 * 24 * 6,
      mime: 'text/plain',
      labels: ['radar', 'requirement'],
      extra: {'status': 'Done', 'type': 'Requirement'},
      content:
          'The forecast screen shows the rain radar of the next 2 hours.\n',
    );
    _addDocument(
      website,
      externalId: 'https://docs.weather-provider.example/api',
      title: 'Provider API overview',
      url: 'https://docs.weather-provider.example/api',
      state: 'extracted',
      minutesAgo: 60 * 24 * 8,
      mime: 'text/html',
      content: '# Provider API overview\n\nThe API answers in JSON. Requests are limited to 60 per minute and key.\n',
    );
    _addDocument(
      obsidian,
      externalId: 'notes/weekly-2026-12.md',
      title: 'Weekly 2026-12',
      url: 'obsidian://open?vault=weather-team&file=notes%2Fweekly-2026-12',
      state: 'extracted',
      minutesAgo: 60 * 24 * 2,
      labels: ['weekly'],
      content: '# Weekly 2026-12\n\n- Decide: [[Offline mode concept]] goes into 2.0\n- Open: widget in 2.1?\n',
    );

    // Entries that come from documents, and one that the maintenance flagged.
    final threeDays = _addKnowledge(
      project,
      kind: 'decision',
      status: 'approved',
      title: 'Offline mode keeps 3 days of hourly data per place',
      body:
          'From the Confluence page "Offline mode concept": the app caches 3 days of hourly data for every saved '
          'place. Alerts are never cached.',
      createdBy: _knowledgeActor('agent', 'Agent (job #7)'),
      minutesAgo: 60 * 24 * 2,
      tags: ['offline', 'cache'],
      confidence: 0.9,
      sources: [
        {
          'kind': 'document',
          'ref': '${confluence['id']}:${offlineDoc['externalId']}',
          'url': offlineDoc['url'],
          'excerpt':
              'The last forecast of every saved place, 3 days of hourly data.',
        },
      ],
    );
    _addKnowledge(
      project,
      kind: 'rule',
      status: 'proposed',
      title: 'Storm warnings go out per region',
      body:
          'From the Confluence page "Alert rules for storm warnings": storm warnings are sent per region (canton or '
          'federal state), not per saved place. From level 3 the app sends a push alert.',
      createdBy: _knowledgeActor('agent', 'Agent (job #7)'),
      minutesAgo: 40,
      tags: ['alerts'],
      confidence: 0.7,
      sources: [
        {
          'kind': 'document',
          'ref': '${confluence['id']}:${alertsDoc['externalId']}',
          'url': alertsDoc['url'],
          'excerpt': 'Storm warnings are sent per region, not per saved place.',
        },
      ],
    );
    final cacheDecision = _knowledge[project]!.firstWhere(
      (entry) =>
          entry['title'] == 'Forecasts are cached on the device for 6 hours',
    );
    _knowledgeEdges.add((
      from: _text(threeDays, 'id'),
      to: _text(cacheDecision, 'id'),
      kind: 'concerns',
    ));
    final provider = _knowledge[project]!.firstWhere(
      (entry) => entry['title'] == 'The weather data comes from one provider',
    );
    provider['body'] =
        '${provider['body']} The Confluence page "Data providers" describes the setup.';
    (provider['sources']! as List<Object?>).add({
      'id': _id(),
      'kind': 'document',
      'ref': '${confluence['id']}:${providerDoc['externalId']}',
      'url': providerDoc['url'],
      'excerpt': 'Since March the forecasts come from two providers.',
    });
    provider['sourceCount'] = (provider['sources']! as List<Object?>).length;
    provider['flaggedReason'] = 'The Confluence page "Data providers" changed 3 days ago and now lists two providers with a fallback.';
    provider['flaggedAt'] = _time(60 * 24 * 2);
    (provider['history']! as List<Object?>).add({
      'id': _id(),
      'at': _time(60 * 24 * 2),
      'actor': _knowledgeActor('system', 'hello-orca'),
      'action': 'flagged',
      'note': provider['flaggedReason'],
      'snapshot': null,
    });

    _maintenance[project] = {
      'enabled': true,
      'intervalDays': 7,
      'lastRunAt': _time(60 * 24 * 2),
      'lastJobId': _id(),
      'lastJobNumber': 5,
      'flaggedCount': 1,
    };
  }

  _Json _flaggedCount(String project) => {
    ..._maintenance[project]!,
    'flaggedCount': [
      for (final entry in _knowledge[project] ?? const <_Json>[])
        if (entry['flaggedAt'] != null) entry,
    ].length,
  };

  /// A knowledge card on the demo board for each of two entries.
  void _seedKnowledgeCards(String project) {
    final main = _text(_boardsOf(project).first, 'id');
    final by = {
      'kind': 'user',
      'userId': user['id'],
      'name': user['displayName'],
    };
    var z = _board[main]!.length;
    for (final (title, y) in [
      ('Forecasts are cached on the device for 6 hours', 90),
      ('Weather alerts need the offline cache first', 200),
    ]) {
      final entry = _knowledge[project]!.firstWhere((e) => e['title'] == title);
      _board[main]!.add({
        'id': _id(),
        'z': z++,
        'data': {
          'kind': 'knowledge',
          'x': 780,
          'y': y,
          'w': 260,
          'h': 84,
          'entryId': entry['id'],
          'entryKind': entry['kind'],
          'title': title,
        },
        'createdBy': by,
        'updatedBy': by,
        'createdAt': _time(30),
        'updatedAt': _time(30),
      });
    }
  }

  _Json _sourceById(String project, String id) =>
      (_sources[project] ?? const <_Json>[])
          .where((source) => source['id'] == id)
          .firstOrNull ??
      (throw const _NotFound());

  /// Starts a manual sync: the run is `running` first and succeeds after the reply delay, like a host would.
  _Json _startSync(String project, String id) {
    final source = _sourceById(project, id);
    if ((source['lastSync'] as _Json?)?['status'] == 'running') {
      throw const FormatException('running');
    }
    final run = _syncRun(source, minutesAgo: 0, status: 'running');
    _emit('knowledgeSourcesChanged', project, null, sourceId: id);
    _later(() {
      final documents = (source['counters']! as _Json)['documents']! as int;
      run
        ..['status'] = 'succeeded'
        ..['finishedAt'] = _time(0)
        ..['seen'] = documents
        ..['changed'] = 1
        ..['unchanged'] = documents - 1
        ..['extractionSkipped'] = 'nothing new';
      final counters = source['counters']! as _Json;
      counters['syncsTotal'] = (counters['syncsTotal']! as int) + 1;
      _emit('knowledgeSourcesChanged', project, null, sourceId: id);
    });
    return {'runId': run['id'], 'status': 'queued'};
  }

  _Json _listDocuments(String project, Map<String, String> query) {
    final text = (query['q'] ?? '').toLowerCase();
    final sourceId = query['sourceId'];
    final limit = int.tryParse(query['limit'] ?? '') ?? 30;
    final offset = int.tryParse(query['offset'] ?? '') ?? 0;
    final matches = [
      for (final document in _documents[project] ?? const <_Json>[])
        if ((sourceId == null || document['sourceId'] == sourceId) &&
            (text.isEmpty ||
                '${document['title']} ${document['content']}'
                    .toLowerCase()
                    .contains(text)))
          document,
    ]..sort((a, b) => _text(b, 'changedAt').compareTo(_text(a, 'changedAt')));
    return {
      'documents': [
        for (final document in matches.skip(offset).take(limit))
          {
            for (final MapEntry(:key, :value) in document.entries)
              if (key != 'content' &&
                  key != 'metadata' &&
                  key != 'chunkCount' &&
                  key != 'extractedAt')
                key: value,
          },
      ],
      'total': matches.length,
      'limit': limit,
      'offset': offset,
    };
  }

  _Json _updateMaintenance(String project, Object? request) {
    final settings = _maintenance[project] ?? (throw const _NotFound());
    if (request is! _Json || request.isEmpty) {
      throw const FormatException('maintenance');
    }
    if (request['enabled'] case final bool enabled) {
      settings['enabled'] = enabled;
    }
    if (request['intervalDays'] case final int days
        when days >= 1 && days <= 90) {
      settings['intervalDays'] = days;
    }
    return _flaggedCount(project);
  }

  _Json _runMaintenance(String project) {
    final settings = _maintenance[project] ?? (throw const _NotFound());
    settings['lastRunAt'] = _time(0);
    settings['lastJobNumber'] = _nextJobNumber;
    return {'jobId': _id(), 'jobNumber': _nextJobNumber, 'candidates': 4};
  }

  /// `POST .../knowledge/from-board-element`: a note of a board becomes an entry with source kind `board`.
  _Json _knowledgeFromBoardElement(String project, Object? request) {
    final (boardId, elementId, kind, title) = switch (request) {
      {'boardId': final String board, 'elementId': final String element} => (
        board,
        element,
        switch (request['kind']) {
          final String kind => kind,
          _ => 'fact',
        },
        switch (request['title']) {
          final String title when title.trim().isNotEmpty => title.trim(),
          _ => null,
        },
      ),
      _ => throw const FormatException('boardId'),
    };
    final element = (_board[boardId] ?? (throw const _NotFound()))
        .where((element) => element['id'] == elementId)
        .firstOrNull;
    final data = element?['data'];
    if (data is! _Json || data['kind'] != 'note' && data['kind'] != 'text') {
      throw const _NotFound();
    }
    final text = _text(data, 'text').trim();
    final firstLine = text.split('\n').first;
    final trusted =
        (_knowledgeSettingsOf(project)['trustedSources']! as List<Object?>)
            .contains('board');
    final entry = _addKnowledge(
      project,
      kind: kind,
      status: trusted ? 'approved' : 'proposed',
      title:
          title ??
          (firstLine.length > 120
              ? '${firstLine.substring(0, 117)}…'
              : firstLine),
      body: text,
      createdBy: _knowledgeActor('user', _text(user, 'displayName')),
      minutesAgo: 0,
      sources: [
        {
          'kind': 'board',
          'ref': '$boardId:$elementId',
          'url': null,
          'excerpt': text.length > 300 ? text.substring(0, 300) : text,
        },
      ],
    );
    _emit('knowledgeChanged', project, null);
    return _knowledgeListShape(entry);
  }

  late DateTime _now;

  String _project(String name, String description) {
    final id = _id();
    _projects.add({
      'id': id,
      'workspaceId': _workspace['id'],
      'name': name,
      'description': description,
      'createdAt': _time(60 * 24 * 12),
      'archivedAt': null,
      'remoteWorkAllowed': true,
    });
    return id;
  }

  _Json _addJob({
    required String project,
    required _Json root,
    required (String, String, String) agent,
    required String instruction,
    required String status,
    required int startedMinutesAgo,
    int? finishedMinutesAgo,
    bool coordinator = false,
    String? changeSet,
    String? activity,
    String? model,
  }) {
    final id = _id();
    final number = _nextJobNumber++;
    final (handle, name, team) = agent;
    final job = <String, Object?>{
      'id': id,
      'projectId': project,
      'number': number,
      'agentId': _id(),
      'agentHandle': handle,
      'agentName': name,
      'teamId': null,
      'teamName': team,
      'instruction': instruction,
      'repositoryAliases': ['weather-app'],
      'createdById': user['id'],
      'createdByName': user['displayName'],
      'priority': 0,
      'status': status,
      'runnerId': _runnerId,
      'hostName': 'build-server',
      'runnerOwnerName': user['displayName'],
      'queueReason': null,
      'error': null,
      'threadRootMessageId': root['id'],
      'branch': 'orca/job-$number',
      'retryOfJobId': null,
      'requestedByJobId': null,
      'coordinator': coordinator,
      'createdAt': _time(startedMinutesAgo + 1),
      'startedAt': _time(startedMinutesAgo),
      'finishedAt': finishedMinutesAgo == null
          ? null
          : _time(finishedMinutesAgo),
      'model': model,
      'effort': null,
      'usage': finishedMinutesAgo == null
          ? null
          : {
              'costUsd': 0.42,
              'inputTokens': 1600,
              'outputTokens': 3210,
              'cacheTokens': 118400,
              'cacheWriteTokens': 8000,
              'contextTokens': 41000,
            },
      'attempt': 1,
      'activity': activity,
      'latestReply': null,
      'changeSetStatus': changeSet,
      // Auto-merge is off in the demo project: an open change set waits for a human.
      'pendingDecision': changeSet == 'open' ? 'approval' : null,
      'usageLimitUntil': null,
      'waitingForLogin': null,
      'reviewsJobId': null,
      'closedAt': null,
      'closeReason': null,
    };
    _jobs[id] = job;
    root['jobId'] = id;
    if (changeSet != null) {
      _repositories[id] = [
        {
          'alias': 'weather-app',
          'branch': 'orca/job-$number',
          'pushed': true,
          'commitCount': 3,
          'pullRequestUrl':
              'https://github.com/example/weather-app/pull/${40 + number}',
          'compareUrl': null,
          'error': null,
          'prNumber': 40 + number,
          'prState': changeSet == 'merged' ? 'merged' : 'open',
          'mergeable': true,
          'mergeCommitSha': null,
          'mergeError': null,
          'mergeOrder': 0,
        },
      ];
      _changeSets[id] = {
        'id': _id(),
        'jobId': id,
        'status': changeSet,
        'mergeMethod': 'squash',
        'approvedById': changeSet == 'merged' ? user['id'] : null,
        'approvedByName': changeSet == 'merged' ? user['displayName'] : null,
        'approvedAt': changeSet == 'merged'
            ? _time(finishedMinutesAgo ?? 0)
            : null,
        'mergedAt': changeSet == 'merged'
            ? _time(finishedMinutesAgo ?? 0)
            : null,
        'error': null,
        'mergeableByOrca': true,
        'canApprove': changeSet == 'open',
        'canResolveConflicts': false,
      };
    }
    return job;
  }

  _Json _message({
    required String project,
    required String kind,
    required String body,
    String? author,
    String? thread,
    String? job,
    String? plan,
    int minutesAgo = 0,
    _Json? question,
    List<_Json> attachments = const [],
    List<_Json> files = const [],
    String? chat,
  }) {
    final human = kind == 'human';
    final message = <String, Object?>{
      'id': _id(),
      'projectId': project,
      'threadId': thread,
      'chatId': chat,
      'kind': kind,
      'authorUserId': human ? user['id'] : null,
      'authorName': human ? user['displayName'] : author,
      'authorAgentId': human ? null : _id(),
      'body': body,
      'mentions': const <Object?>[],
      'jobId': job,
      'question': question,
      'planId': plan,
      'knowledgeHint': null,
      'attachments': attachments,
      'files': files,
      'createdAt': minutesAgo == 0 ? _time(0) : _time(minutesAgo),
    };
    _messages.add(message);
    return message;
  }

  _Json _task(
    String key,
    String target,
    String name,
    String instruction,
    List<String> dependsOn,
  ) => {
    'key': key,
    'target': target,
    'targetName': name,
    'instruction': instruction,
    'repositories': ['weather-app'],
    'dependsOn': dependsOn,
    'jobId': null,
    'jobNumber': null,
    'jobStatus': null,
    'queueReason': null,
  };

  static const String _demoRepositoryId =
      'de300000-0000-4000-8000-000000000002';
  static const String _demoTeamId = 'de300000-0000-4000-8000-000000000003';

  /// The team of the demo project (also as a workspace template).
  _Json _demoTeam({String? project}) {
    _Json agent(String id, String name, String handle, String role) => {
      'id': id,
      'name': name,
      'handle': handle,
      'rolePrompt': role,
      'capability': 'claude',
      'repositoryAliases': const <String>[],
      'permissions': {'mode': 'edit', 'allowedCommands': const <String>[]},
      'model': 'sonnet',
      'effort': null,
      'providerId': null,
    };
    return {
      'id': _demoTeamId,
      if (project != null) ...{
        'projectId': project,
        'templateId': null,
      } else
        'workspaceId': _workspace['id'],
      'name': 'Team App',
      'handle': 'app',
      'task': 'Build the weather app.',
      'goal': 'A fast, friendly app.',
      'description': 'Frontend and backend of the weather app.',
      'workingMode': '',
      'agents': [
        agent(
          'de300000-0000-4000-8000-000000000004',
          'Frontend',
          'frontend',
          'You build the screens.',
        ),
        agent(
          'de300000-0000-4000-8000-000000000005',
          'Backend',
          'backend',
          'You build the API.',
        ),
      ],
      'createdAt': _time(60 * 24 * 12),
      if (project == null) 'updatedAt': _time(60 * 24 * 12),
    };
  }

  _Json _candidate(String kind, String handle, String label, String? detail) =>
      {'kind': kind, 'handle': handle, 'label': label, 'detail': detail};

  _Json _outputEntry(int seq, int minutesAgo, List<(String, String)> chunks) =>
      {
        'seq': seq,
        'chunks': [
          for (final (kind, text) in chunks) {'kind': kind, 'text': text},
        ],
        'createdAt': _time(minutesAgo),
      };

  // ------------------------------------------------------------------ Helpers

  _Json _job(String id) => _jobs[id] ?? (throw const _NotFound());

  _Json _plan(String id) => _plans[id] ?? (throw const _NotFound());

  _Json _jobDetail(_Json job) {
    final id = _text(job, 'id');
    return {
      ...job,
      'repositories': _repositories[id] ?? const <_Json>[],
      'changeSet': _changeSets[id],
      'summaryLength': null,
    };
  }

  _Json? _chatFile(String id) {
    final file = _files[id];
    return file == null
        ? null
        : {
            'fileId': id,
            'path': 'chat/${file.name}',
            'fileName': file.name,
            'mimeType': file.mimeType,
            'sizeBytes': file.bytes.length,
          };
  }

  _Json _reply(_Json message) => {
    'messageId': message['id'],
    'body': message['body'],
    'createdAt': message['createdAt'],
  };

  void _updateJob(_Json job, _Json changes, {bool emit = true}) {
    job.addAll(changes);
    if (emit) {
      _emit('jobUpdated', _text(job, 'projectId'), null, job: job);
    }
  }

  void _emit(
    String type,
    String project,
    _Json? message, {
    _Json? job,
    String? sourceId,
  }) {
    if (_closed) {
      return;
    }
    _events.add(
      jsonEncode({
        'type': type,
        'projectId': project,
        'message': ?message,
        'job': ?job,
        if (type == 'knowledgeSourcesChanged') 'sourceId': sourceId,
      }),
    );
  }

  void _later(void Function() action) {
    if (_closed) {
      return;
    }
    _timers.add(
      Timer(replyDelay, () {
        if (!_closed) {
          action();
        }
      }),
    );
  }

  String _id() =>
      'de000000-0000-4000-8000-${(_nextId++).toRadixString(16).padLeft(12, '0')}';

  /// Time `minutes` before the start (0: now), as the server writes it.
  String _time(int minutes) {
    final base = minutes == 0 ? DateTime.now().toUtc() : _now;
    final value = base.subtract(Duration(minutes: minutes));
    return DateTime.utc(
      value.year,
      value.month,
      value.day,
      value.hour,
      value.minute,
      value.second,
    ).toIso8601String();
  }

  static Object? _decode(Uint8List body) =>
      body.isEmpty ? null : decodeJsonText(utf8.decode(body));

  /// `name` of a board request.
  static String _nameOf(Uint8List body) => switch (_decode(body)) {
    {'name': final String name} => name.trim(),
    _ => 'Board',
  };

  static List<Object?> _list(Object? value) =>
      value is List<Object?> ? value : const <Object?>[];

  static _Json _question(_Json message) => switch (message['question']) {
    final _Json question => question,
    _ => const <String, Object?>{},
  };

  static String? _questionId(_Json message) => switch (message['question']) {
    {'id': final String id} => id,
    _ => null,
  };

  static String _mimeType(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) {
      return 'image/png';
    }
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
      return 'image/jpeg';
    }
    if (lower.endsWith('.gif')) {
      return 'image/gif';
    }
    if (lower.endsWith('.webp')) {
      return 'image/webp';
    }
    return 'application/octet-stream';
  }

  static http.StreamedResponse _json(
    Object? value, [
    int status = 200,
    Map<String, String> headers = const {},
  ]) => http.StreamedResponse(
    Stream.value(utf8.encode(jsonEncode(value))),
    status,
    headers: {'content-type': 'application/json', ...headers},
  );

  static http.StreamedResponse _bytes(Uint8List bytes, String mimeType) =>
      http.StreamedResponse(
        Stream.value(bytes),
        200,
        headers: {'content-type': mimeType},
      );

  static http.StreamedResponse _empty() =>
      http.StreamedResponse(const Stream.empty(), 204);
}

class _NotFound implements Exception {
  const _NotFound();
}

final class _DemoLiveConnection implements LiveConnection {
  _DemoLiveConnection(this.messages);

  @override
  final Stream<Object?> messages;

  @override
  void add(String text) {
    // Subscriptions need no answer: the demo backend has only these projects.
  }

  @override
  Future<void> close() async {}
}
