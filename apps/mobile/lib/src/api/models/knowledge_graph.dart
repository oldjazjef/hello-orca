import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

// Knowledge base, stage 2 (`knowledge-graph.ts`): metrics of the graph, traceability and coverage, the hint card in
// the chat, the project starter and the briefing. Unknown enum values from a newer server never fail a response.

String? _uuidOrNull(Object? value) =>
    value is String && isUuid(value) ? value : null;

List<String> _uuidList(Object? value) => switch (value) {
  final List<Object?> items => [
    for (final item in items)
      if (item is String && isUuid(item)) item,
  ],
  _ => const <String>[],
};

// ---------------------------------------------------------------- Graph

/// Why an entry is a gap (`KnowledgeGapReason`). Unknown reasons count as [conceptWithoutRuleOrFact].
enum KnowledgeGapReason {
  requirementNotImplemented('requirement_not_implemented'),
  decisionNotJustified('decision_not_justified'),
  decisionWithoutReason('decision_without_reason'),
  conceptWithoutRuleOrFact('concept_without_rule_or_fact');

  const KnowledgeGapReason(this.wire);

  final String wire;

  static KnowledgeGapReason fromWire(String wire) => values.firstWhere(
    (reason) => reason.wire == wire,
    orElse: () => KnowledgeGapReason.conceptWithoutRuleOrFact,
  );
}

/// Why an entry bridges projects (`bridges[].reason`). Unknown reasons count as [conceptInProjects].
enum KnowledgeBridgeReason {
  conceptInProjects('concept_in_projects'),
  similarAcrossProjects('similar_across_projects');

  const KnowledgeBridgeReason(this.wire);

  final String wire;

  static KnowledgeBridgeReason fromWire(String wire) => values.firstWhere(
    (reason) => reason.wire == wire,
    orElse: () => KnowledgeBridgeReason.conceptInProjects,
  );
}

/// A node of the graph (`KnowledgeGraphNode`); the app uses it for titles, kinds and clusters.
class KnowledgeGraphNode {
  const KnowledgeGraphNode({
    required this.id,
    required this.kind,
    required this.status,
    required this.title,
    required this.scope,
    required this.projectId,
    required this.degree,
    required this.stale,
    required this.clusterId,
  });

  factory KnowledgeGraphNode.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'kind': String kind,
      'status': String status,
      'title': String title,
      'scope': String scope,
    }
        when isUuid(id) =>
      KnowledgeGraphNode(
        id: id,
        kind: KnowledgeKind.fromWire(kind),
        status: KnowledgeStatus.fromWire(status),
        title: title,
        scope: KnowledgeScope.fromWire(scope),
        projectId: _uuidOrNull(json['projectId']),
        degree: switch (json['degree']) {
          final int degree => degree,
          _ => 0,
        },
        stale: json['stale'] == true,
        clusterId: switch (json['clusterId']) {
          final int id => id,
          _ => 0,
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeGraphNode'),
  };

  final String id;
  final KnowledgeKind kind;
  final KnowledgeStatus status;
  final String title;
  final KnowledgeScope scope;
  final String? projectId;

  /// Number of relations in the returned graph (both directions).
  final int degree;

  /// Not confirmed or edited for `staleDays`.
  final bool stale;
  final int clusterId;
}

/// A relation of the graph (`KnowledgeGraphEdge`).
class KnowledgeGraphEdge {
  const KnowledgeGraphEdge({
    required this.id,
    required this.from,
    required this.to,
    required this.kind,
  });

  factory KnowledgeGraphEdge.fromJson(Object? json) => switch (json) {
    {'id': String id, 'from': String from, 'to': String to, 'kind': String kind}
        when isUuid(id) && isUuid(from) && isUuid(to) =>
      KnowledgeGraphEdge(
        id: id,
        from: from,
        to: to,
        kind: KnowledgeEdgeKind.fromWire(kind),
      ),
    _ => throw ApiFormatException.shape('KnowledgeGraphEdge'),
  };

  final String id;
  final String from;
  final String to;
  final KnowledgeEdgeKind kind;
}

/// A group of closely linked entries with its density (`KnowledgeGraphCluster`).
class KnowledgeGraphCluster {
  const KnowledgeGraphCluster({
    required this.id,
    required this.size,
    required this.label,
    required this.density,
  });

  factory KnowledgeGraphCluster.fromJson(Object? json) => switch (json) {
    {'id': int id, 'size': int size, 'label': String label, 'density': num d} =>
      KnowledgeGraphCluster(
        id: id,
        size: size,
        label: label,
        density: d.toDouble().clamp(0, 1),
      ),
    _ => throw ApiFormatException.shape('KnowledgeGraphCluster'),
  };

  final int id;
  final int size;

  /// The most frequent tag of its entries, otherwise the title of its best connected entry; may be empty.
  final String label;

  /// Relations inside the cluster divided by the possible relations (0 to 1).
  final double density;
}

class KnowledgeGap {
  const KnowledgeGap({required this.entryId, required this.reason});

  factory KnowledgeGap.fromJson(Object? json) => switch (json) {
    {'entryId': String entryId, 'reason': String reason} when isUuid(entryId) =>
      KnowledgeGap(
        entryId: entryId,
        reason: KnowledgeGapReason.fromWire(reason),
      ),
    _ => throw ApiFormatException.shape('KnowledgeGap'),
  };

  final String entryId;
  final KnowledgeGapReason reason;
}

class KnowledgeContradiction {
  const KnowledgeContradiction({
    required this.edgeId,
    required this.fromId,
    required this.toId,
  });

  factory KnowledgeContradiction.fromJson(Object? json) => switch (json) {
    {'edgeId': String edgeId, 'fromId': String fromId, 'toId': String toId}
        when isUuid(edgeId) && isUuid(fromId) && isUuid(toId) =>
      KnowledgeContradiction(edgeId: edgeId, fromId: fromId, toId: toId),
    _ => throw ApiFormatException.shape('KnowledgeContradiction'),
  };

  final String edgeId;
  final String fromId;
  final String toId;
}

class KnowledgeStaleEntry {
  const KnowledgeStaleEntry({required this.entryId, required this.days});

  factory KnowledgeStaleEntry.fromJson(Object? json) => switch (json) {
    {'entryId': String entryId, 'days': int days} when isUuid(entryId) =>
      KnowledgeStaleEntry(entryId: entryId, days: days),
    _ => throw ApiFormatException.shape('KnowledgeStaleEntry'),
  };

  final String entryId;
  final int days;
}

class KnowledgeBridge {
  const KnowledgeBridge({
    required this.entryId,
    required this.projectIds,
    required this.reason,
  });

  factory KnowledgeBridge.fromJson(Object? json) => switch (json) {
    {'entryId': String entryId, 'reason': String reason} when isUuid(entryId) =>
      KnowledgeBridge(
        entryId: entryId,
        projectIds: _uuidList(json['projectIds']),
        reason: KnowledgeBridgeReason.fromWire(reason),
      ),
    _ => throw ApiFormatException.shape('KnowledgeBridge'),
  };

  final String entryId;
  final List<String> projectIds;
  final KnowledgeBridgeReason reason;
}

/// Measures of the graph (`KnowledgeGraphMetrics`).
class KnowledgeGraphMetrics {
  const KnowledgeGraphMetrics({
    required this.nodeCount,
    required this.edgeCount,
    required this.density,
    required this.clusters,
    required this.gaps,
    required this.contradictions,
    required this.stale,
    required this.bridges,
  });

  factory KnowledgeGraphMetrics.fromJson(Object? json) => switch (json) {
    {
      'nodeCount': int nodeCount,
      'edgeCount': int edgeCount,
      'density': num density,
      'clusters': List<Object?> clusters,
      'gaps': List<Object?> gaps,
      'contradictions': List<Object?> contradictions,
      'stale': List<Object?> stale,
      'bridges': List<Object?> bridges,
    } =>
      KnowledgeGraphMetrics(
        nodeCount: nodeCount,
        edgeCount: edgeCount,
        density: density.toDouble().clamp(0, 1),
        clusters: clusters.map(KnowledgeGraphCluster.fromJson).toList(),
        gaps: gaps.map(KnowledgeGap.fromJson).toList(),
        contradictions: contradictions
            .map(KnowledgeContradiction.fromJson)
            .toList(),
        stale: stale.map(KnowledgeStaleEntry.fromJson).toList(),
        bridges: bridges.map(KnowledgeBridge.fromJson).toList(),
      ),
    _ => throw ApiFormatException.shape('KnowledgeGraphMetrics'),
  };

  final int nodeCount;
  final int edgeCount;

  /// Relations divided by the possible relations over all entries (0 to 1).
  final double density;
  final List<KnowledgeGraphCluster> clusters;
  final List<KnowledgeGap> gaps;
  final List<KnowledgeContradiction> contradictions;
  final List<KnowledgeStaleEntry> stale;
  final List<KnowledgeBridge> bridges;
}

/// Response of `GET .../knowledge/graph` (`KnowledgeGraphResponse`).
class KnowledgeGraph {
  const KnowledgeGraph({
    required this.nodes,
    required this.edges,
    required this.metrics,
    required this.truncated,
    required this.total,
    required this.projects,
  });

  factory KnowledgeGraph.fromJson(Object? json) => switch (json) {
    {
      'nodes': List<Object?> nodes,
      'edges': List<Object?> edges,
      'metrics': final Object? metrics,
    } =>
      KnowledgeGraph(
        nodes: nodes.map(KnowledgeGraphNode.fromJson).toList(),
        edges: edges.map(KnowledgeGraphEdge.fromJson).toList(),
        metrics: KnowledgeGraphMetrics.fromJson(metrics),
        truncated: json['truncated'] == true,
        total: switch (json['total']) {
          final int total => total,
          _ => nodes.length,
        },
        projects: switch (json['projects']) {
          final List<Object?> projects => {
            for (final project in projects)
              if (project case {
                'id': final String id,
                'name': final String name,
              })
                id: name,
          },
          _ => const <String, String>{},
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeGraphResponse'),
  };

  final List<KnowledgeGraphNode> nodes;
  final List<KnowledgeGraphEdge> edges;
  final KnowledgeGraphMetrics metrics;

  /// More entries matched than the server returns; the newest are shown.
  final bool truncated;
  final int total;

  /// Names of the projects behind `projectId` of the nodes.
  final Map<String, String> projects;

  KnowledgeGraphNode? nodeById(String id) {
    for (final node in nodes) {
      if (node.id == id) {
        return node;
      }
    }
    return null;
  }
}

// ---------------------------------------------------------------- Traceability and coverage

/// A link of the chain from requirement to test (`KnowledgeTraceStage`). Unknown stages count as [job].
enum KnowledgeTraceStage {
  requirement('requirement'),
  decision('decision'),
  plan('plan'),
  job('job'),
  pullRequest('pull_request'),
  test('test');

  const KnowledgeTraceStage(this.wire);

  final String wire;

  static KnowledgeTraceStage fromWire(String wire) => values.firstWhere(
    (stage) => stage.wire == wire,
    orElse: () => KnowledgeTraceStage.job,
  );
}

/// One link of the chain: an entry (requirement, decision) or a source (plan, job, pull request, test).
class KnowledgeTraceItem {
  const KnowledgeTraceItem({
    required this.stage,
    required this.entryId,
    required this.label,
    required this.ref,
    required this.url,
    required this.sourceKind,
  });

  factory KnowledgeTraceItem.fromJson(Object? json) => switch (json) {
    {'stage': String stage, 'entryId': String entryId, 'label': String label}
        when isUuid(entryId) =>
      KnowledgeTraceItem(
        stage: KnowledgeTraceStage.fromWire(stage),
        entryId: entryId,
        label: label,
        ref: switch (json['ref']) {
          final String ref when ref.isNotEmpty => ref,
          _ => null,
        },
        url: switch (json['url']) {
          final String url when url.isNotEmpty => url,
          _ => null,
        },
        sourceKind: switch (json['sourceKind']) {
          final String kind => KnowledgeSourceKind.fromWire(kind),
          _ => null,
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeTraceItem'),
  };

  final KnowledgeTraceStage stage;

  /// The entry for requirements and decisions; the entry that carries the source otherwise.
  final String entryId;
  final String label;

  /// `job #12`, a pull request number or a test path; `null` for entries.
  final String? ref;
  final String? url;
  final KnowledgeSourceKind? sourceKind;

  /// Requirements and decisions are entries and open their detail; sources do not.
  bool get isEntry =>
      stage == KnowledgeTraceStage.requirement ||
      stage == KnowledgeTraceStage.decision;
}

class KnowledgeTraceStageItems {
  const KnowledgeTraceStageItems({required this.stage, required this.items});

  factory KnowledgeTraceStageItems.fromJson(Object? json) => switch (json) {
    {'stage': String stage, 'items': List<Object?> items} =>
      KnowledgeTraceStageItems(
        stage: KnowledgeTraceStage.fromWire(stage),
        items: items.map(KnowledgeTraceItem.fromJson).toList(),
      ),
    _ => throw ApiFormatException.shape('KnowledgeTraceStage'),
  };

  final KnowledgeTraceStage stage;
  final List<KnowledgeTraceItem> items;
}

/// Response of `GET .../knowledge/:id/trace` (`KnowledgeTrace`).
class KnowledgeTrace {
  const KnowledgeTrace({required this.entryId, required this.stages});

  factory KnowledgeTrace.fromJson(Object? json) => switch (json) {
    {'entryId': String entryId, 'stages': List<Object?> stages}
        when isUuid(entryId) =>
      KnowledgeTrace(
        entryId: entryId,
        stages: stages.map(KnowledgeTraceStageItems.fromJson).toList(),
      ),
    _ => throw ApiFormatException.shape('KnowledgeTrace'),
  };

  final String entryId;
  final List<KnowledgeTraceStageItems> stages;

  /// Items of [stage]; empty if the chain has nothing there.
  List<KnowledgeTraceItem> itemsOf(KnowledgeTraceStage stage) => [
    for (final group in stages)
      if (group.stage == stage) ...group.items,
  ];
}

/// How far a requirement is (`KnowledgeCoverageState`). Unknown states count as [open].
enum KnowledgeCoverageState {
  open('open'),
  implemented('implemented'),
  tested('tested');

  const KnowledgeCoverageState(this.wire);

  final String wire;

  static KnowledgeCoverageState fromWire(String wire) => values.firstWhere(
    (state) => state.wire == wire,
    orElse: () => KnowledgeCoverageState.open,
  );
}

class KnowledgeCoverageItem {
  const KnowledgeCoverageItem({
    required this.entryId,
    required this.title,
    required this.status,
    required this.state,
    required this.jobs,
    required this.pullRequests,
    required this.tests,
  });

  factory KnowledgeCoverageItem.fromJson(Object? json) => switch (json) {
    {
      'entryId': String entryId,
      'title': String title,
      'status': String status,
      'state': String state,
    }
        when isUuid(entryId) =>
      KnowledgeCoverageItem(
        entryId: entryId,
        title: title,
        status: KnowledgeStatus.fromWire(status),
        state: KnowledgeCoverageState.fromWire(state),
        jobs: switch (json['jobs']) {
          final int value => value,
          _ => 0,
        },
        pullRequests: switch (json['pullRequests']) {
          final int value => value,
          _ => 0,
        },
        tests: switch (json['tests']) {
          final int value => value,
          _ => 0,
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeCoverageItem'),
  };

  final String entryId;
  final String title;
  final KnowledgeStatus status;
  final KnowledgeCoverageState state;

  /// How many jobs, pull requests and tests are linked.
  final int jobs;
  final int pullRequests;
  final int tests;
}

/// Response of `GET .../knowledge/coverage` (`KnowledgeCoverage`).
class KnowledgeCoverage {
  const KnowledgeCoverage({required this.items});

  factory KnowledgeCoverage.fromJson(Object? json) => switch (json) {
    {'items': List<Object?> items} => KnowledgeCoverage(
      items: items.map(KnowledgeCoverageItem.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('KnowledgeCoverage'),
  };

  final List<KnowledgeCoverageItem> items;

  int count(KnowledgeCoverageState state) =>
      items.where((item) => item.state == state).length;
}

// ---------------------------------------------------------------- Proactive hints in the chat

/// When a hint appeared (`KnowledgeHintStage`). Unknown stages count as [request].
enum KnowledgeHintStage {
  request('request'),
  plan('plan'),
  job('job');

  const KnowledgeHintStage(this.wire);

  final String wire;

  static KnowledgeHintStage fromWire(String wire) => values.firstWhere(
    (stage) => stage.wire == wire,
    orElse: () => KnowledgeHintStage.request,
  );
}

/// `hints`: information only; `ask`: asks whether to apply; `auto`: tells which rules were applied. Unknown modes
/// count as [hints] (nothing to answer).
enum KnowledgeHintMode {
  hints('hints'),
  ask('ask'),
  auto('auto');

  const KnowledgeHintMode(this.wire);

  final String wire;

  static KnowledgeHintMode fromWire(String wire) => values.firstWhere(
    (mode) => mode.wire == wire,
    orElse: () => KnowledgeHintMode.hints,
  );
}

/// `pending`: an `ask` card that waits for an answer. Unknown states count as [info].
enum KnowledgeHintStatus {
  pending('pending'),
  applied('applied'),
  declined('declined'),
  never('never'),
  info('info');

  const KnowledgeHintStatus(this.wire);

  final String wire;

  static KnowledgeHintStatus fromWire(String wire) => values.firstWhere(
    (status) => status.wire == wire,
    orElse: () => KnowledgeHintStatus.info,
  );
}

/// The answer to an `ask` card (`KnowledgeHintChoice`).
enum KnowledgeHintChoice {
  yes('yes'),
  no('no'),
  never('never');

  const KnowledgeHintChoice(this.wire);

  final String wire;
}

/// An entry named by a hint (`KnowledgeHintEntry`).
class KnowledgeHintEntry {
  const KnowledgeHintEntry({
    required this.entryId,
    required this.kind,
    required this.title,
    required this.snippet,
    required this.scope,
    required this.projectId,
    required this.origin,
  });

  factory KnowledgeHintEntry.fromJson(Object? json) => switch (json) {
    {'entryId': String entryId, 'kind': String kind, 'title': String title}
        when isUuid(entryId) =>
      KnowledgeHintEntry(
        entryId: entryId,
        kind: KnowledgeKind.fromWire(kind),
        title: title,
        snippet: switch (json['snippet']) {
          final String snippet => snippet,
          _ => '',
        },
        scope: switch (json['scope']) {
          final String scope => KnowledgeScope.fromWire(scope),
          _ => KnowledgeScope.project,
        },
        projectId: _uuidOrNull(json['projectId']),
        origin: switch (json['origin']) {
          final String origin => origin,
          _ => '',
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeHintEntry'),
  };

  final String entryId;
  final KnowledgeKind kind;
  final String title;

  /// First sentence of the entry.
  final String snippet;
  final KnowledgeScope scope;
  final String? projectId;

  /// Name of the project (or workspace / instance) the entry comes from.
  final String origin;
}

/// The "Related knowledge" card under a request, a plan or a job start (`KnowledgeHint`), carried by a system message.
class KnowledgeHint {
  const KnowledgeHint({
    required this.id,
    required this.mode,
    required this.stage,
    required this.status,
    required this.entries,
    this.appliedEntryIds = const <String>[],
    this.answeredBy,
  });

  factory KnowledgeHint.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'mode': String mode,
      'stage': String stage,
      'status': String status,
      'entries': List<Object?> entries,
    }
        when isUuid(id) =>
      KnowledgeHint(
        id: id,
        mode: KnowledgeHintMode.fromWire(mode),
        stage: KnowledgeHintStage.fromWire(stage),
        status: KnowledgeHintStatus.fromWire(status),
        entries: entries.map(KnowledgeHintEntry.fromJson).toList(),
        appliedEntryIds: _uuidList(json['appliedEntryIds']),
        answeredBy: switch (json['answeredBy']) {
          final String name when name.isNotEmpty => name,
          _ => null,
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeHint'),
  };

  /// A card that cannot be read is not shown; the message's text stands in. `null` if [json] is not a card.
  static KnowledgeHint? tryParse(Object? json) {
    if (json == null) {
      return null;
    }
    try {
      return KnowledgeHint.fromJson(json);
    } on ApiFormatException {
      return null;
    }
  }

  final String id;
  final KnowledgeHintMode mode;
  final KnowledgeHintStage stage;
  final KnowledgeHintStatus status;
  final List<KnowledgeHintEntry> entries;

  /// `ask`: the decision entries created when the person said yes.
  final List<String> appliedEntryIds;
  final String? answeredBy;

  /// Waits for "Yes, apply" / "No" / "Never".
  bool get canAnswer =>
      mode == KnowledgeHintMode.ask && status == KnowledgeHintStatus.pending;
}

// ---------------------------------------------------------------- Starter and briefing

/// An entry of another base that fits a new project (`KnowledgeStarterSuggestion`).
class KnowledgeStarterSuggestion {
  const KnowledgeStarterSuggestion({
    required this.entryId,
    required this.kind,
    required this.title,
    required this.body,
    required this.tags,
    required this.scope,
    required this.origin,
    required this.score,
  });

  factory KnowledgeStarterSuggestion.fromJson(Object? json) => switch (json) {
    {'entryId': String entryId, 'kind': String kind, 'title': String title}
        when isUuid(entryId) =>
      KnowledgeStarterSuggestion(
        entryId: entryId,
        kind: KnowledgeKind.fromWire(kind),
        title: title,
        body: switch (json['body']) {
          final String body => body,
          _ => '',
        },
        tags: switch (json['tags']) {
          final List<Object?> tags => [
            for (final tag in tags)
              if (tag is String) tag,
          ],
          _ => const <String>[],
        },
        scope: switch (json['scope']) {
          final String scope => KnowledgeScope.fromWire(scope),
          _ => KnowledgeScope.project,
        },
        origin: switch (json['origin']) {
          final String origin => origin,
          _ => '',
        },
        score: switch (json['score']) {
          final num score => score.toDouble(),
          _ => 0,
        },
      ),
    _ => throw ApiFormatException.shape('KnowledgeStarterSuggestion'),
  };

  final String entryId;
  final KnowledgeKind kind;
  final String title;
  final String body;
  final List<String> tags;
  final KnowledgeScope scope;

  /// Where the entry comes from (a project, the workspace or the instance).
  final String origin;

  /// How well it fits the project's name and description (higher is better).
  final double score;
}

/// Most entries one starter request copies (`KNOWLEDGE_STARTER_MAX`).
const int knowledgeStarterMax = 30;

/// Response of `POST .../knowledge/starter` (`KnowledgeStarterResponse`).
class KnowledgeStarterResult {
  const KnowledgeStarterResult({required this.created, required this.skipped});

  factory KnowledgeStarterResult.fromJson(Object? json) => switch (json) {
    {'created': int created, 'skipped': int skipped} => KnowledgeStarterResult(
      created: created,
      skipped: skipped,
    ),
    _ => throw ApiFormatException.shape('KnowledgeStarterResponse'),
  };

  final int created;
  final int skipped;
}

/// Response of `POST .../knowledge/briefing` (`KnowledgeBriefingJobResponse`).
class KnowledgeBriefingJob {
  const KnowledgeBriefingJob({required this.jobId, required this.jobNumber});

  factory KnowledgeBriefingJob.fromJson(Object? json) => switch (json) {
    {'jobId': String jobId, 'jobNumber': int jobNumber} when isUuid(jobId) =>
      KnowledgeBriefingJob(jobId: jobId, jobNumber: jobNumber),
    _ => throw ApiFormatException.shape('KnowledgeBriefingJobResponse'),
  };

  final String jobId;
  final int jobNumber;
}
