import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';

import 'dart:ui' show Rect;

import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/api/models/access_tokens.dart';
import 'package:orca_mobile/src/api/models/board.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/api/models/review.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';
import 'package:orca_mobile/src/demo/demo_backend.dart';

void main() {
  late DemoBackend backend;
  late OrcaApiClient api;
  late List<ProjectServerMessage> events;
  late StreamSubscription<Object?> subscription;
  final image = Uint8List.fromList([1, 2, 3]);

  setUp(() async {
    backend = DemoBackend(
      now: DateTime.utc(2026, 12, 16, 12),
      replyDelay: const Duration(milliseconds: 5),
      loadImage: () async => image,
    );
    api = OrcaApiClient(
      baseUrl: demoBaseUrl,
      httpClient: backend,
      sessionCookie: demoSession,
    );
    events = [];
    final connection = await backend.connect(api.streamUri, const {});
    subscription = connection.messages.listen((raw) {
      if (raw is String) {
        events.add(ProjectServerMessage.fromJson(decodeJsonText(raw)));
      }
    });
  });

  tearDown(() async {
    await subscription.cancel();
    backend.close();
  });

  Future<({String workspace, String project})> firstProject() async {
    final workspace = (await api.listWorkspaces()).first.id;
    final project = (await api.listProjects(workspace)).first.id;
    return (workspace: workspace, project: project);
  }

  test(
    'sign-in data, workspaces and projects parse with the app models',
    () async {
      final login = await api.login(email: 'any@example.org', password: 'x');
      expect(login.user.displayName, isNotEmpty);
      expect((await api.me()).email, login.user.email);
      final workspaces = await api.listWorkspaces();
      expect(workspaces, isNotEmpty);
      final projects = await api.listProjects(workspaces.first.id);
      expect(projects.length, greaterThanOrEqualTo(2));
      expect(projects.first.remoteWorkAllowed, isTrue);
    },
  );

  test('every seeded job, its output, plan and runners load', () async {
    final ids = await firstProject();
    final messages = await api.listMessages(ids.workspace, ids.project);
    expect(messages.messages, isNotEmpty);
    expect(messages.messages.any((m) => m.question != null), isTrue);
    expect(messages.messages.any((m) => m.planId != null), isTrue);

    final jobs = await api.listJobs(ids.workspace, ids.project);
    var attachments = 0;
    expect(
      jobs.map((job) => job.status).toSet(),
      containsAll(<JobStatus>[
        JobStatus.running,
        JobStatus.succeeded,
        JobStatus.waitingForInput,
      ]),
    );
    for (final job in jobs) {
      final detail = await api.getJob(ids.workspace, ids.project, job.id);
      expect(detail.job.id, job.id);
      await api.jobOutput(ids.workspace, ids.project, job.id);
      final thread = await api.listMessages(
        ids.workspace,
        ids.project,
        threadId: job.threadRootMessageId,
      );
      expect(thread.messages, isNotEmpty);
      attachments += thread.messages.expand((m) => m.attachments).length;
    }
    expect(attachments, greaterThan(0), reason: 'an agent posted a screenshot');
    expect(await api.listRunners(ids.workspace, ids.project), isNotEmpty);
    expect(await api.mentionCandidates(ids.workspace, ids.project), isNotEmpty);
    expect(await api.threadImages(ids.workspace, ids.project), isNotEmpty);
  });

  test('a sent message is stored and an agent answers live', () async {
    final ids = await firstProject();
    final sent = await api.postMessage(
      ids.workspace,
      ids.project,
      body: 'Hello demo',
    );
    expect(sent.body, 'Hello demo');
    await Future<void>.delayed(const Duration(milliseconds: 50));
    final created = events.whereType<MessageCreatedEvent>().toList();
    expect(
      created.any((event) => event.message.authorAgentId != null),
      isTrue,
      reason: 'a simulated agent replies',
    );
    final reloaded = await api.listMessages(ids.workspace, ids.project);
    expect(reloaded.messages.any((m) => m.id == sent.id), isTrue);
  });

  test('answering the question resumes the job', () async {
    final ids = await firstProject();
    final messages = await api.listMessages(ids.workspace, ids.project);
    final question = messages.messages
        .map((m) => m.question)
        .whereType<ChatQuestion>()
        .firstWhere((q) => q.status == QuestionStatus.pending);
    await api.answerQuestion(
      ids.workspace,
      ids.project,
      question.id!,
      choice: 0,
    );
    await Future<void>.delayed(const Duration(milliseconds: 50));
    final updated = events.whereType<MessageUpdatedEvent>();
    expect(
      updated.any(
        (event) =>
            event.message.question?.id == question.id &&
            event.message.question?.status == QuestionStatus.answered,
      ),
      isTrue,
    );
    expect(
      events.whereType<JobUpdatedEvent>().any(
        (event) => event.job.status == JobStatus.running,
      ),
      isTrue,
    );
  });

  test('sending a review stores the verdicts and resumes the job', () async {
    final ids = await firstProject();
    final messages = await api.listMessages(ids.workspace, ids.project);
    final question = messages.messages
        .map((m) => m.question)
        .whereType<ChatQuestion>()
        .firstWhere((q) => q.review != null);
    expect(question.review!.reference!.images, isNotEmpty);
    expect(question.review!.images, hasLength(2));
    await api.answerReview(
      ids.workspace,
      ids.project,
      question.id!,
      verdicts: const [
        ReviewVerdict(approved: true),
        ReviewVerdict(
          approved: false,
          comment: 'Outline is too thick',
          marks: [ReviewMark(x: 0.5, y: 0.25)],
        ),
      ],
    );
    await Future<void>.delayed(const Duration(milliseconds: 50));
    final updated = events.whereType<MessageUpdatedEvent>().firstWhere(
      (event) => event.message.question?.id == question.id,
    );
    final verdicts = updated.message.question!.review!.verdicts!;
    expect(verdicts.map((verdict) => verdict.approved), [true, false]);
    expect(verdicts.last.marks.single.y, 0.25);
  });

  test('the plan can be approved and the change set merged', () async {
    final ids = await firstProject();
    final messages = await api.listMessages(ids.workspace, ids.project);
    final planId = messages.messages
        .firstWhere((m) => m.planId != null)
        .planId!;
    final plan = await api.getPlan(ids.workspace, ids.project, planId);
    expect(plan.status, PlanStatus.proposed);
    final approved = await api.approvePlan(ids.workspace, ids.project, planId);
    expect(approved.status, isNot(PlanStatus.proposed));

    final jobs = await api.listJobs(ids.workspace, ids.project);
    final withChanges = jobs.firstWhere(
      (job) => job.changeSetStatus == ChangeSetStatus.open,
    );
    final merged = await api.approveAndMerge(
      ids.workspace,
      ids.project,
      withChanges.id,
    );
    expect(merged.status, ChangeSetStatus.merged);
  });

  test('photos are kept in memory and images come from the app', () async {
    final ids = await firstProject();
    final upload = await api.uploadChatFile(
      ids.workspace,
      ids.project,
      name: 'photo.jpg',
      bytes: Uint8List.fromList([9, 8, 7]),
    );
    final message = await api.postMessage(
      ids.workspace,
      ids.project,
      body: 'See photo',
      fileIds: [upload.id],
    );
    expect(message.files.single.fileName, 'photo.jpg');
    expect(await api.fileBytes(ids.workspace, ids.project, upload.id), [
      9,
      8,
      7,
    ]);
    final images = await api.threadImages(ids.workspace, ids.project);
    final attachment = images.first.attachment;
    expect(
      await api.attachmentBytes(ids.workspace, ids.project, attachment.id),
      image,
    );
  });

  test('anything else answers like a missing route', () async {
    final ids = await firstProject();
    await expectLater(
      api.rejectPlan(ids.workspace, ids.project, 'unknown'),
      throwsA(isA<OrcaException>()),
    );
  });

  test('serves separate chats, files and the board', () async {
    final ids = await firstProject();
    final chats = await api.listChats(ids.workspace, ids.project);
    expect(chats.map((chat) => chat.title), contains('Ideas for 2.1'));
    final ideas = chats.firstWhere((chat) => chat.title == 'Ideas for 2.1');
    final page = await api.listMessages(
      ids.workspace,
      ids.project,
      chatId: ideas.id,
    );
    expect(page.messages, hasLength(2));
    expect(
      page.messages.every((message) => message.chatId == ideas.id),
      isTrue,
    );

    final icon = (await api.listFiles(
      ids.workspace,
      ids.project,
    )).files.firstWhere((file) => file.path == 'design/icons/sun.png');
    final moved = await api.moveFiles(ids.workspace, ids.project, const [
      MoveItem.folder(from: 'design/icons', to: 'design/mira'),
    ]);
    expect(moved.movedFiles, 2);
    expect(moved.updatedReferences, ['Mira']);
    final files = await api.listFiles(ids.workspace, ids.project);
    expect(
      files.files.firstWhere((file) => file.id == icon.id).path,
      'design/mira/sun.png',
    );
    expect(files.references[icon.id], ['Mira']);
    expect(
      files.files.map((file) => file.path),
      contains('docs/release-2.0.md'),
    );
    final markdown = files.files.firstWhere(
      (file) => file.path == 'docs/release-2.0.md',
    );
    expect(
      String.fromCharCodes(
        await api.fileBytes(ids.workspace, ids.project, markdown.id),
      ),
      startsWith('# Release 2.0'),
    );

    final boards = await api.listBoards(ids.workspace, ids.project);
    expect(boards.map((board) => board.name), ['Board', 'Characters']);
    final board = await api.getBoard(
      ids.workspace,
      ids.project,
      boards.first.id,
    );
    expect(board.elements.length, greaterThan(8));
    final changes = await api.boardChanges(
      ids.workspace,
      ids.project,
      boards.first.id,
      board.version,
    );
    expect(changes.reset, isFalse);
    final created = await api.createBoard(ids.workspace, ids.project, 'Ideas');
    final renamed = await api.renameBoard(
      ids.workspace,
      ids.project,
      created.id,
      'Level ideas',
    );
    expect(renamed.name, 'Level ideas');
    await api.deleteBoard(ids.workspace, ids.project, created.id);
    expect(await api.listBoards(ids.workspace, ids.project), hasLength(2));
    expect(changes.reset, isFalse);

    // Drawing in the demo: operations apply in memory, one version each.
    final id = newBoardId();
    final result = await api.boardOps(
      ids.workspace,
      ids.project,
      boards.first.id,
      [
        BoardCreateOp(
          id,
          const BoardNote(
            rect: Rect.fromLTWH(0, 0, 200, 200),
            text: 'Demo',
            color: 0xFFFFF3BF,
          ),
        ),
        BoardUpdateOp(id, {'text': 'Demo 2'}),
      ],
    );
    expect(result.version, board.version + 2);
    expect((result.elements.single.data as BoardNote).text, 'Demo 2');
    final deleted = await api.boardOps(
      ids.workspace,
      ids.project,
      boards.first.id,
      [BoardDeleteOp(id)],
    );
    expect(deleted.deleted, [id]);
    expect(deleted.version, board.version + 3);
    final uploaded = await api.uploadFile(
      ids.workspace,
      ids.project,
      path: 'board/2026-12-21/abc-photo.png',
      bytes: Uint8List.fromList([1, 2, 3]),
    );
    expect(uploaded.path, 'board/2026-12-21/abc-photo.png');
  });

  test('serves references, loop protection and verify results', () async {
    final ids = await firstProject();
    final references = await api.listReferences(ids.workspace, ids.project);
    final mira = references.firstWhere((reference) => reference.slug == 'mira');
    expect(mira.title, 'Mira');
    expect(mira.sheet?.palette, contains('#7cc4f2'));
    expect(mira.images, isNotEmpty);

    final jobs = await api.listJobs(ids.workspace, ids.project);
    expect(jobs.any((job) => job.verify?.ok ?? false), isTrue);
    final held = jobs.firstWhere((job) => job.chainHeld);
    final decided = await api.decideChain(
      ids.workspace,
      ids.project,
      held.id,
      proceed: false,
    );
    expect(decided.chainHeld, isFalse);

    final zip = await api.filesArchive(
      ids.workspace,
      ids.project,
      fileIds: const [],
      folders: const ['design'],
    );
    expect(zip.take(2), [0x50, 0x4b]);
  });

  test('sources, runs, documents, maintenance and board link work', () async {
    final ids = await firstProject();
    final sources = await api.listKnowledgeSources(ids.workspace, ids.project);
    expect(
      sources.map((source) => source.connectorId),
      containsAll(['confluence', 'jira', 'website', 'obsidian']),
    );
    final confluence = sources.firstWhere(
      (source) => source.connectorId == 'confluence',
    );
    final runs = await api.listKnowledgeSourceRuns(
      ids.workspace,
      ids.project,
      confluence.id,
    );
    expect(runs, isNotEmpty);

    final documents = await api.listKnowledgeDocuments(
      ids.workspace,
      ids.project,
      sourceId: confluence.id,
      query: 'offline',
    );
    final offline = documents.documents.firstWhere(
      (d) => d.title == 'Offline mode concept',
    );
    final document = await api.getKnowledgeDocument(
      ids.workspace,
      ids.project,
      offline.id,
    );
    expect(document.content, contains('Offline mode concept'));

    await api.syncKnowledgeSource(ids.workspace, ids.project, confluence.id);
    expect(events.whereType<KnowledgeSourcesChangedEvent>(), isNotEmpty);
    final running = (await api.listKnowledgeSources(
      ids.workspace,
      ids.project,
    )).firstWhere((source) => source.id == confluence.id);
    expect(running.syncing, isTrue);
    await Future<void>.delayed(const Duration(milliseconds: 50));
    final done = (await api.listKnowledgeSources(
      ids.workspace,
      ids.project,
    )).firstWhere((source) => source.id == confluence.id);
    expect(done.syncing, isFalse);

    final maintenance = await api.updateKnowledgeMaintenance(
      ids.workspace,
      ids.project,
      intervalDays: 14,
    );
    expect(maintenance.intervalDays, 14);
    expect(maintenance.flaggedCount, 1);
    expect(
      (await api.runKnowledgeMaintenance(
        ids.workspace,
        ids.project,
      )).candidates,
      greaterThan(0),
    );

    final flagged = (await api.listKnowledge(
      ids.workspace,
      ids.project,
      query: 'one provider',
    )).entries.single;
    expect(flagged.flagged, isTrue);

    final boards = await api.listBoards(ids.workspace, ids.project);
    final board = await api.getBoard(
      ids.workspace,
      ids.project,
      boards.first.id,
    );
    expect(
      board.elements.any((element) => element.data is BoardKnowledge),
      isTrue,
    );
    final note = board.elements.firstWhere(
      (element) => element.data is BoardNote,
    );
    final saved = await api.knowledgeFromBoardElement(
      ids.workspace,
      ids.project,
      boardId: boards.first.id,
      elementId: note.id,
      kind: KnowledgeKind.fact,
    );
    expect(saved.uncertain, isTrue);
  });

  test(
    'the knowledge base can be listed, reviewed and filled from a message',
    () async {
      final ids = await firstProject();
      final review = await api.knowledgeReviewCount(ids.workspace, ids.project);
      expect(review, greaterThan(0));

      final proposed = await api.listKnowledge(
        ids.workspace,
        ids.project,
        status: KnowledgeStatus.proposed,
      );
      expect(proposed.total, review);
      expect(proposed.entries.every((entry) => entry.uncertain), isTrue);

      final found = await api.listKnowledge(
        ids.workspace,
        ids.project,
        query: 'offline',
      );
      expect(found.entries, isNotEmpty);

      final approved = found.entries.firstWhere(
        (entry) => entry.status == KnowledgeStatus.approved,
      );
      final detail = await api.getKnowledge(
        ids.workspace,
        ids.project,
        approved.id,
      );
      expect(detail.sources, isNotEmpty);
      expect(detail.edgesOut.length + detail.edgesIn.length, greaterThan(0));
      expect(detail.history, isNotEmpty);

      // Activity reports the waiting review for the project.
      final activity = await api.chatActivity(ids.workspace);
      expect(
        activity.any(
          (entry) =>
              entry.projectId == ids.project &&
              entry.reasons.contains(AttentionReason.knowledge),
        ),
        isTrue,
      );

      await api.approveKnowledge(
        ids.workspace,
        ids.project,
        proposed.entries.first.id,
      );
      await api.rejectKnowledge(
        ids.workspace,
        ids.project,
        proposed.entries[1].id,
        reason: 'Wrong.',
      );
      expect(
        await api.knowledgeReviewCount(ids.workspace, ids.project),
        review - 2,
      );
      final result = await api.bulkApproveKnowledge(
        ids.workspace,
        ids.project,
        [for (final entry in proposed.entries.skip(2)) entry.id],
      );
      expect(result.approved, proposed.total - 2);

      final message = (await api.listMessages(
        ids.workspace,
        ids.project,
      )).messages.firstWhere((m) => m.kind == ChatMessageKind.human);
      final saved = await api.knowledgeFromMessage(
        ids.workspace,
        ids.project,
        messageId: message.id,
        kind: KnowledgeKind.rule,
      );
      expect(saved.kind, KnowledgeKind.rule);
      expect(saved.title, isNotEmpty);
      expect(events.any((event) => event is KnowledgeChangedEvent), isTrue);
    },
  );

  test('the knowledge settings are kept and checked', () async {
    final ids = await firstProject();
    final settings = await api.getKnowledgeSettings(ids.workspace, ids.project);
    expect(settings.proactivity, KnowledgeProactivity.ask);
    final saved = await api.updateKnowledgeSettings(
      ids.workspace,
      ids.project,
      settings.copyWith(
        proactivity: KnowledgeProactivity.hints,
        reviewers: KnowledgeReviewers.members,
      ),
    );
    expect(saved.proactivity, KnowledgeProactivity.hints);
    expect(
      (await api.getKnowledgeSettings(ids.workspace, ids.project)).reviewers,
      KnowledgeReviewers.members,
    );
  });

  test('the graph, coverage and trace of the knowledge base load', () async {
    final ids = await firstProject();
    final graph = await api.getKnowledgeGraph(ids.workspace, ids.project);
    expect(graph.nodes, isNotEmpty);
    expect(graph.metrics.density, greaterThan(0));
    expect(graph.metrics.clusters.length, greaterThan(1));
    expect(graph.metrics.gaps, isNotEmpty);
    expect(graph.metrics.contradictions, isNotEmpty);
    expect(graph.metrics.stale, isNotEmpty);
    expect(graph.metrics.bridges, isNotEmpty);
    expect(graph.projects, isNotEmpty);

    final coverage = await api.getKnowledgeCoverage(ids.workspace, ids.project);
    expect({
      for (final item in coverage.items) item.state,
    }, containsAll(KnowledgeCoverageState.values));

    final tested = coverage.items.firstWhere(
      (item) => item.state == KnowledgeCoverageState.tested,
    );
    final trace = await api.getKnowledgeTrace(
      ids.workspace,
      ids.project,
      tested.entryId,
    );
    expect(trace.itemsOf(KnowledgeTraceStage.requirement), isNotEmpty);
    expect(trace.itemsOf(KnowledgeTraceStage.decision), isNotEmpty);
    expect(trace.itemsOf(KnowledgeTraceStage.pullRequest), isNotEmpty);
    expect(trace.itemsOf(KnowledgeTraceStage.test), isNotEmpty);
  });

  test('the demo chat has a pending hint that can be answered once', () async {
    final ids = await firstProject();
    final messages = await api.listMessages(ids.workspace, ids.project);
    final card = messages.messages
        .where((message) => message.knowledgeHint?.canAnswer ?? false)
        .single;
    final hint = card.knowledgeHint!;
    expect(hint.entries, isNotEmpty);
    final before = (await api.listKnowledge(ids.workspace, ids.project)).total;

    final answered = await api.answerKnowledgeHint(
      ids.workspace,
      ids.project,
      hint.id,
      KnowledgeHintChoice.yes,
    );
    expect(answered.status, KnowledgeHintStatus.applied);
    expect(answered.appliedEntryIds.length, hint.entries.length);
    expect(
      (await api.listKnowledge(ids.workspace, ids.project)).total,
      before + hint.entries.length,
    );
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(events.whereType<MessageUpdatedEvent>(), isNotEmpty);
    await expectLater(
      api.answerKnowledgeHint(
        ids.workspace,
        ids.project,
        hint.id,
        KnowledgeHintChoice.no,
      ),
      throwsA(
        isA<ApiHttpException>().having((e) => e.statusCode, 'status', 409),
      ),
    );
  });

  test('"never" suppresses the entries and the reset clears them', () async {
    final ids = await firstProject();
    final messages = await api.listMessages(ids.workspace, ids.project);
    final hint = messages.messages
        .map((message) => message.knowledgeHint)
        .whereType<KnowledgeHint>()
        .firstWhere((hint) => hint.canAnswer);
    final answered = await api.answerKnowledgeHint(
      ids.workspace,
      ids.project,
      hint.id,
      KnowledgeHintChoice.never,
    );
    expect(answered.status, KnowledgeHintStatus.never);
    var settings = await api.getKnowledgeSettings(ids.workspace, ids.project);
    expect(settings.suppressedEntryIds.length, hint.entries.length);
    expect(settings.maxHints, 3);
    settings = await api.resetSuppressedKnowledge(ids.workspace, ids.project);
    expect(settings.suppressedEntryIds, isEmpty);
    final changed = await api.updateKnowledgeSettings(
      ids.workspace,
      ids.project,
      settings.copyWith(maxHints: 5),
    );
    expect(changed.maxHints, 5);
  });

  test(
    'the starter suggests knowledge for an empty project and copies it',
    () async {
      final workspace = (await api.listWorkspaces()).first.id;
      final projects = await api.listProjects(workspace);
      final empty = projects.last.id;
      expect(
        (await api.listKnowledge(workspace, empty)).total,
        0,
        reason: 'the second demo project has no knowledge of its own',
      );
      final suggestions = await api.knowledgeStarterSuggestions(
        workspace,
        empty,
      );
      expect(suggestions, isNotEmpty);
      expect(
        suggestions.every(
          (item) =>
              item.kind == KnowledgeKind.rule ||
              item.kind == KnowledgeKind.decision,
        ),
        isTrue,
      );
      final result = await api.applyKnowledgeStarter(workspace, empty, [
        for (final item in suggestions.take(2)) item.entryId,
      ]);
      expect(result.created, 2);
      final copied = await api.listKnowledge(workspace, empty);
      expect(copied.total, 2);
      expect(
        copied.entries.every(
          (entry) => entry.status == KnowledgeStatus.approved,
        ),
        isTrue,
      );
    },
  );

  test('the briefing starts a job in the chat', () async {
    final ids = await firstProject();
    final job = await api.startKnowledgeBriefing(ids.workspace, ids.project);
    expect(job.jobNumber, greaterThan(0));
    final jobs = await api.listJobs(ids.workspace, ids.project);
    expect(jobs.any((item) => item.id == job.jobId), isTrue);
  });

  test('access tokens are listed, created once and revoked', () async {
    final before = await api.listAccessTokens();
    expect(before.tokens, hasLength(2));
    expect(before.projects, isNotEmpty);
    final created = await api.createAccessToken(
      name: 'Desktop',
      scope: AccessTokenScope.read,
      allProjects: false,
      projectIds: [before.projects.first.id],
      expiresInDays: null,
    );
    expect(created.token, startsWith('orca_pat_'));
    expect(created.token, endsWith(created.accessToken.hint));
    expect(created.accessToken.expiresAt, isNull);
    expect(created.accessToken.projects.single.id, before.projects.first.id);
    await api.revokeAccessToken(created.accessToken.id);
    final after = await api.listAccessTokens();
    expect(after.tokens, hasLength(3));
    expect(after.tokens.first.revoked, isTrue);
  });

  test('health, time travel and export of the knowledge', () async {
    final ids = await firstProject();
    final health = await api.getKnowledgeHealth(ids.workspace, ids.project);
    expect(health.score, inInclusiveRange(0, 100));
    expect(health.components, hasLength(6));
    expect(health.history.length, greaterThan(1));
    expect(health.history.last.score, health.score);

    // The demo starts on 2026-12-16; a week before, only the older entries existed.
    final today = await api.listKnowledge(ids.workspace, ids.project);
    final past = await api.listKnowledge(
      ids.workspace,
      ids.project,
      asOf: '2026-12-08',
    );
    expect(past.total, inExclusiveRange(0, today.total));
    final graph = await api.getKnowledgeGraph(
      ids.workspace,
      ids.project,
      asOf: '2026-12-08',
    );
    expect(graph.nodes.length, lessThan(today.total));
    final entry = await api.getKnowledge(
      ids.workspace,
      ids.project,
      past.entries.first.id,
      asOf: '2026-12-08',
    );
    expect(entry.entry.title, past.entries.first.title);
    // The past view does not change today's.
    expect(
      (await api.listKnowledge(ids.workspace, ids.project)).total,
      today.total,
    );

    final zip = await api.exportKnowledge(ids.workspace, ids.project);
    expect(zip.sublist(0, 4), [0x50, 0x4b, 0x03, 0x04]);
  });
}
