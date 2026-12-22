import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Kind of a knowledge entry (`KnowledgeKind`). Unknown kinds from a newer server count as [concept].
enum KnowledgeKind {
  requirement('requirement'),
  decision('decision'),
  rule('rule'),
  fact('fact'),
  content('content'),
  concept('concept');

  const KnowledgeKind(this.wire);

  final String wire;

  static KnowledgeKind fromWire(String wire) => values.firstWhere(
    (kind) => kind.wire == wire,
    orElse: () => KnowledgeKind.concept,
  );
}

/// Status of an entry (`KnowledgeStatus`). `proposed` waits for a review. Unknown values count as [outdated].
enum KnowledgeStatus {
  proposed('proposed'),
  approved('approved'),
  rejected('rejected'),
  outdated('outdated'),
  superseded('superseded');

  const KnowledgeStatus(this.wire);

  final String wire;

  static KnowledgeStatus fromWire(String wire) => values.firstWhere(
    (status) => status.wire == wire,
    orElse: () => KnowledgeStatus.outdated,
  );
}

/// Where a knowledge base lives (`KnowledgeScope`). Unknown values count as [project].
enum KnowledgeScope {
  instance('instance'),
  workspace('workspace'),
  project('project');

  const KnowledgeScope(this.wire);

  final String wire;

  static KnowledgeScope fromWire(String wire) => values.firstWhere(
    (scope) => scope.wire == wire,
    orElse: () => KnowledgeScope.project,
  );
}

/// Which bases a project's list covers (`KnowledgeScopeFilter`).
enum KnowledgeScopeFilter {
  own('own'),
  shared('shared'),
  workspace('workspace'),
  instance('instance'),
  all('all');

  const KnowledgeScopeFilter(this.wire);

  final String wire;
}

/// Where a statement comes from (`KnowledgeSourceKind`). Unknown kinds count as [manual].
enum KnowledgeSourceKind {
  manual('manual'),
  chatMessage('chat_message'),
  plan('plan'),
  reference('reference'),
  repoFile('repo_file'),
  job('job'),
  feedback('feedback'),
  humanAnswer('human_answer'),
  pullRequest('pull_request'),
  test('test'),
  // Stage 3: a document of a connector and a board element.
  document('document'),
  board('board');

  const KnowledgeSourceKind(this.wire);

  final String wire;

  static KnowledgeSourceKind fromWire(String wire) => values.firstWhere(
    (kind) => kind.wire == wire,
    orElse: () => KnowledgeSourceKind.manual,
  );
}

/// Type of a relation between two entries (`KnowledgeEdgeKind`). Unknown kinds count as [similarTo].
enum KnowledgeEdgeKind {
  justifies('justifies'),
  implements('implements'),
  supersedes('supersedes'),
  contradicts('contradicts'),
  dependsOn('depends_on'),
  concerns('concerns'),
  similarTo('similar_to');

  const KnowledgeEdgeKind(this.wire);

  final String wire;

  static KnowledgeEdgeKind fromWire(String wire) => values.firstWhere(
    (kind) => kind.wire == wire,
    orElse: () => KnowledgeEdgeKind.similarTo,
  );
}

/// What happened to an entry (`KnowledgeAction`). Unknown actions count as [statusChanged].
enum KnowledgeAction {
  created('created'),
  edited('edited'),
  approved('approved'),
  rejected('rejected'),
  merged('merged'),
  promoted('promoted'),
  statusChanged('status_changed'),
  // Stage 3: knowledge maintenance flagged the entry as probably outdated.
  flagged('flagged');

  const KnowledgeAction(this.wire);

  final String wire;

  static KnowledgeAction fromWire(String wire) => values.firstWhere(
    (action) => action.wire == wire,
    orElse: () => KnowledgeAction.statusChanged,
  );
}

/// How eagerly agents use and extend the knowledge (`KnowledgeProactivity`).
enum KnowledgeProactivity {
  off('off'),
  silent('silent'),
  hints('hints'),
  ask('ask'),
  auto('auto');

  const KnowledgeProactivity(this.wire);

  final String wire;

  static KnowledgeProactivity fromWire(String wire) => values.firstWhere(
    (level) => level.wire == wire,
    orElse: () => KnowledgeProactivity.silent,
  );
}

/// Who may review proposed entries (`KnowledgeReviewers`).
enum KnowledgeReviewers {
  ownerAdmin('owner_admin'),
  members('members');

  const KnowledgeReviewers(this.wire);

  final String wire;

  static KnowledgeReviewers fromWire(String wire) => values.firstWhere(
    (reviewers) => reviewers.wire == wire,
    orElse: () => KnowledgeReviewers.ownerAdmin,
  );
}

/// Which sibling projects see this project's knowledge (`KnowledgeShareWith`).
enum KnowledgeShareWith {
  none('none'),
  all('all'),
  selected('selected');

  const KnowledgeShareWith(this.wire);

  final String wire;

  static KnowledgeShareWith fromWire(String wire) => values.firstWhere(
    (share) => share.wire == wire,
    orElse: () => KnowledgeShareWith.none,
  );
}

/// Longest title of an entry (`KNOWLEDGE_TITLE_MAX`).
const int knowledgeTitleMax = 200;

/// Longest reason of a rejection (`KNOWLEDGE_REASON_MAX`).
const int knowledgeReasonMax = 1000;

/// Most entries of one bulk approval (`KNOWLEDGE_BULK_MAX`).
const int knowledgeBulkMax = 100;

/// Entries a hint names by default and at most (`DEFAULT_KNOWLEDGE_MAX_HINTS`, `KNOWLEDGE_MAX_HINTS_LIMIT`).
const int defaultKnowledgeMaxHints = 3;
const int knowledgeMaxHintsLimit = 5;

/// Source kinds that count as trusted by default (`DEFAULT_TRUSTED_SOURCES`).
const Set<KnowledgeSourceKind> defaultTrustedSources = {
  KnowledgeSourceKind.repoFile,
  KnowledgeSourceKind.humanAnswer,
  KnowledgeSourceKind.chatMessage,
};

/// Who did something (`KnowledgeActor`): a person, an agent ("Agent (job #12)") or hello-orca itself.
class KnowledgeActor {
  const KnowledgeActor({required this.kind, required this.name});

  factory KnowledgeActor.fromJson(Object? json) => switch (json) {
    {'kind': String kind, 'name': String name} => KnowledgeActor(
      kind: kind,
      name: name,
    ),
    _ => throw ApiFormatException.shape('KnowledgeActor'),
  };

  /// `user`, `agent` or `system`.
  final String kind;
  final String name;
}

/// An entry in lists and search results (`KnowledgeEntry`).
class KnowledgeEntry {
  const KnowledgeEntry({
    required this.id,
    required this.scope,
    required this.projectId,
    required this.kind,
    required this.status,
    required this.title,
    required this.body,
    required this.tags,
    required this.confidence,
    required this.createdBy,
    required this.createdAt,
    required this.updatedAt,
    required this.sourceCount,
    this.flaggedReason,
    this.flaggedAt,
  });

  factory KnowledgeEntry.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'scope': String scope,
      'kind': String kind,
      'status': String status,
      'title': String title,
      'body': String body,
      'tags': List<Object?> tags,
      'createdBy': final Object? createdBy,
      'createdAt': String createdAt,
      'updatedAt': String updatedAt,
      'sourceCount': int sourceCount,
    }
        when isUuid(id) &&
            isIsoTimestamp(createdAt) &&
            isIsoTimestamp(updatedAt) =>
      KnowledgeEntry(
        id: id,
        scope: KnowledgeScope.fromWire(scope),
        projectId: switch (json['projectId']) {
          final String projectId when isUuid(projectId) => projectId,
          _ => null,
        },
        kind: KnowledgeKind.fromWire(kind),
        status: KnowledgeStatus.fromWire(status),
        title: title,
        body: body,
        tags: [
          for (final tag in tags)
            if (tag is String) tag,
        ],
        confidence: switch (json['confidence']) {
          final num value => value.toDouble(),
          _ => null,
        },
        createdBy: KnowledgeActor.fromJson(createdBy),
        createdAt: parseIsoTimestamp(createdAt),
        updatedAt: parseIsoTimestamp(updatedAt),
        sourceCount: sourceCount,
        flaggedReason: switch (json['flaggedReason']) {
          final String reason when reason.trim().isNotEmpty => reason,
          _ => null,
        },
        flaggedAt: switch (json['flaggedAt']) {
          final String at when isIsoTimestamp(at) => parseIsoTimestamp(at),
          _ => null,
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeEntry'),
  };

  final String id;
  final KnowledgeScope scope;

  /// The project whose base holds the entry (scope project); `null` for workspace and instance entries.
  final String? projectId;
  final KnowledgeKind kind;
  final KnowledgeStatus status;
  final String title;

  /// Markdown.
  final String body;
  final List<String> tags;

  /// 0 to 1, if known.
  final double? confidence;
  final KnowledgeActor createdBy;
  final DateTime createdAt;
  final DateTime updatedAt;
  final int sourceCount;

  /// Why knowledge maintenance flagged the entry as probably outdated, and when (cleared on edit or approval).
  final String? flaggedReason;
  final DateTime? flaggedAt;

  /// Proposed, not yet reviewed by a human: shown as uncertain.
  bool get uncertain => status == KnowledgeStatus.proposed;

  /// Knowledge maintenance flagged the entry as probably outdated and nobody has looked at it since.
  bool get flagged => flaggedAt != null || flaggedReason != null;
}

/// Response of `GET .../knowledge` (`KnowledgeListResponse`).
class KnowledgeListResponse {
  const KnowledgeListResponse({required this.entries, required this.total});

  factory KnowledgeListResponse.fromJson(Object? json) => switch (json) {
    {'entries': List<Object?> entries, 'total': int total} =>
      KnowledgeListResponse(
        entries: entries.map(KnowledgeEntry.fromJson).toList(),
        total: total,
      ),
    _ => throw ApiFormatException.shape('KnowledgeListResponse'),
  };

  final List<KnowledgeEntry> entries;

  /// All matches, without paging.
  final int total;
}

/// A source of an entry (`KnowledgeSource`).
class KnowledgeSource {
  const KnowledgeSource({
    required this.kind,
    required this.ref,
    required this.url,
    required this.excerpt,
  });

  factory KnowledgeSource.fromJson(Object? json) => switch (json) {
    {'kind': String kind, 'ref': String ref} => KnowledgeSource(
      kind: KnowledgeSourceKind.fromWire(kind),
      ref: ref,
      url: switch (json['url']) {
        final String url when url.isNotEmpty => url,
        _ => null,
      },
      excerpt: switch (json['excerpt']) {
        final String excerpt when excerpt.isNotEmpty => excerpt,
        _ => null,
      },
    ),
    _ => throw ApiFormatException.shape('KnowledgeSource'),
  };

  final KnowledgeSourceKind kind;

  /// Message ID, file path (with line), plan or job number, reference slug …
  final String ref;
  final String? url;
  final String? excerpt;
}

/// The entry at the other end of a relation (`KnowledgeEdgeEnd`).
class KnowledgeEdgeEnd {
  const KnowledgeEdgeEnd({
    required this.kind,
    required this.entryId,
    required this.title,
    required this.entryKind,
    required this.entryStatus,
  });

  factory KnowledgeEdgeEnd.fromJson(Object? json) => switch (json) {
    {
      'kind': String kind,
      'entryId': String entryId,
      'title': String title,
      'entryKind': String entryKind,
      'entryStatus': String entryStatus,
    }
        when isUuid(entryId) =>
      KnowledgeEdgeEnd(
        kind: KnowledgeEdgeKind.fromWire(kind),
        entryId: entryId,
        title: title,
        entryKind: KnowledgeKind.fromWire(entryKind),
        entryStatus: KnowledgeStatus.fromWire(entryStatus),
      ),
    _ => throw ApiFormatException.shape('KnowledgeEdgeEnd'),
  };

  final KnowledgeEdgeKind kind;
  final String entryId;
  final String title;
  final KnowledgeKind entryKind;
  final KnowledgeStatus entryStatus;
}

/// One step in the history of an entry (`KnowledgeHistoryEntry`).
class KnowledgeHistoryEntry {
  const KnowledgeHistoryEntry({
    required this.at,
    required this.actor,
    required this.action,
    required this.note,
  });

  factory KnowledgeHistoryEntry.fromJson(Object? json) => switch (json) {
    {'at': String at, 'actor': final Object? actor, 'action': String action}
        when isIsoTimestamp(at) =>
      KnowledgeHistoryEntry(
        at: parseIsoTimestamp(at),
        actor: KnowledgeActor.fromJson(actor),
        action: KnowledgeAction.fromWire(action),
        note: switch (json['note']) {
          final String note when note.isNotEmpty => note,
          _ => null,
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeHistoryEntry'),
  };

  final DateTime at;
  final KnowledgeActor actor;
  final KnowledgeAction action;
  final String? note;
}

/// An entry with sources, relations in both directions and history (`KnowledgeEntryDetail`).
class KnowledgeEntryDetail {
  const KnowledgeEntryDetail({
    required this.entry,
    required this.sources,
    required this.edgesOut,
    required this.edgesIn,
    required this.history,
  });

  factory KnowledgeEntryDetail.fromJson(Object? json) => switch (json) {
    {
      'sources': List<Object?> sources,
      'edgesOut': List<Object?> edgesOut,
      'edgesIn': List<Object?> edgesIn,
      'history': List<Object?> history,
    } =>
      KnowledgeEntryDetail(
        entry: KnowledgeEntry.fromJson(json),
        sources: sources.map(KnowledgeSource.fromJson).toList(),
        edgesOut: edgesOut.map(KnowledgeEdgeEnd.fromJson).toList(),
        edgesIn: edgesIn.map(KnowledgeEdgeEnd.fromJson).toList(),
        history: history.map(KnowledgeHistoryEntry.fromJson).toList(),
      ),
    _ => throw ApiFormatException.shape('KnowledgeEntryDetail'),
  };

  final KnowledgeEntry entry;

  /// Relations that start at this entry (`this —kind→ other`).
  final List<KnowledgeEdgeEnd> edgesOut;

  /// Relations that end at this entry (`other —kind→ this`).
  final List<KnowledgeEdgeEnd> edgesIn;
  final List<KnowledgeSource> sources;
  final List<KnowledgeHistoryEntry> history;
}

/// Response of `POST .../knowledge/bulk-approve` (`BulkApproveKnowledgeResponse`).
class BulkApproveResult {
  const BulkApproveResult({required this.approved, required this.skipped});

  factory BulkApproveResult.fromJson(Object? json) => switch (json) {
    {'approved': int approved, 'skipped': int skipped} => BulkApproveResult(
      approved: approved,
      skipped: skipped,
    ),
    _ => throw ApiFormatException.shape('BulkApproveKnowledgeResponse'),
  };

  final int approved;
  final int skipped;
}

/// The job started by the last scan (`KnowledgeLastScan`).
class KnowledgeLastScan {
  const KnowledgeLastScan({required this.jobNumber, required this.at});

  factory KnowledgeLastScan.fromJson(Object? json) => switch (json) {
    {'jobNumber': int jobNumber, 'at': String at} when isIsoTimestamp(at) =>
      KnowledgeLastScan(jobNumber: jobNumber, at: parseIsoTimestamp(at)),
    _ => throw ApiFormatException.shape('KnowledgeLastScan'),
  };

  final int jobNumber;
  final DateTime at;
}

/// Knowledge settings of a project (`KnowledgeSettings`).
class KnowledgeSettings {
  const KnowledgeSettings({
    required this.proactivity,
    required this.trustedSources,
    required this.reviewers,
    required this.shareWith,
    required this.shareProjectIds,
    required this.reviewCountsAsWaiting,
    this.lastScan,
    this.maxHints = defaultKnowledgeMaxHints,
    this.suppressedEntryIds = const <String>[],
  });

  factory KnowledgeSettings.fromJson(Object? json) => switch (json) {
    {
      'proactivity': String proactivity,
      'trustedSources': List<Object?> trusted,
      'reviewers': String reviewers,
      'shareWith': String shareWith,
      'shareProjectIds': List<Object?> projectIds,
      'reviewCountsAsWaiting': bool counts,
    } =>
      KnowledgeSettings(
        proactivity: KnowledgeProactivity.fromWire(proactivity),
        trustedSources: {
          for (final kind in trusted)
            if (kind is String) KnowledgeSourceKind.fromWire(kind),
        },
        reviewers: KnowledgeReviewers.fromWire(reviewers),
        shareWith: KnowledgeShareWith.fromWire(shareWith),
        shareProjectIds: [
          for (final id in projectIds)
            if (id is String) id,
        ],
        reviewCountsAsWaiting: counts,
        lastScan: switch (json['lastScan']) {
          null => null,
          final Object scan => KnowledgeLastScan.fromJson(scan),
        },
        maxHints: switch (json['maxHints']) {
          final int value => value.clamp(1, knowledgeMaxHintsLimit),
          _ => defaultKnowledgeMaxHints,
        },
        suppressedEntryIds: switch (json['suppressedEntryIds']) {
          final List<Object?> ids => [
            for (final id in ids)
              if (id is String) id,
          ],
          _ => const <String>[],
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeSettings'),
  };

  final KnowledgeProactivity proactivity;

  /// Source kinds whose entries are approved without a review.
  final Set<KnowledgeSourceKind> trustedSources;
  final KnowledgeReviewers reviewers;
  final KnowledgeShareWith shareWith;

  /// Projects of the workspace that see this project's knowledge when [shareWith] is `selected`.
  final List<String> shareProjectIds;

  /// Whether proposed entries count as "waits on you".
  final bool reviewCountsAsWaiting;
  final KnowledgeLastScan? lastScan;

  /// How many entries a hint or a question names at most (1 to 5).
  final int maxHints;

  /// Entries the project never wants suggested again ("Never for this project").
  final List<String> suppressedEntryIds;

  KnowledgeSettings copyWith({
    KnowledgeProactivity? proactivity,
    Set<KnowledgeSourceKind>? trustedSources,
    KnowledgeReviewers? reviewers,
    KnowledgeShareWith? shareWith,
    List<String>? shareProjectIds,
    bool? reviewCountsAsWaiting,
    int? maxHints,
    List<String>? suppressedEntryIds,
  }) => KnowledgeSettings(
    proactivity: proactivity ?? this.proactivity,
    trustedSources: trustedSources ?? this.trustedSources,
    reviewers: reviewers ?? this.reviewers,
    shareWith: shareWith ?? this.shareWith,
    shareProjectIds: shareProjectIds ?? this.shareProjectIds,
    reviewCountsAsWaiting: reviewCountsAsWaiting ?? this.reviewCountsAsWaiting,
    lastScan: lastScan,
    maxHints: maxHints ?? this.maxHints,
    suppressedEntryIds: suppressedEntryIds ?? this.suppressedEntryIds,
  );

  /// Body of `PUT .../knowledge/settings` (all fields of the form, so the server changes exactly what it shows).
  /// [suppressedEntryIds] is not part of it: the form does not edit them, "Reset" sends them on their own.
  Map<String, Object?> toJson() => {
    'proactivity': proactivity.wire,
    'trustedSources': [
      for (final kind in KnowledgeSourceKind.values)
        if (trustedSources.contains(kind)) kind.wire,
    ],
    'reviewers': reviewers.wire,
    'shareWith': shareWith.wire,
    'shareProjectIds': shareWith == KnowledgeShareWith.selected
        ? shareProjectIds
        : const <String>[],
    'reviewCountsAsWaiting': reviewCountsAsWaiting,
    'maxHints': maxHints,
  };
}
