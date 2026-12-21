import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Status of a sync run (`SyncRunStatus`). Unknown values count as [failed], so a run the app does not understand is
/// never shown as healthy.
enum SyncRunStatus {
  queued('queued'),
  running('running'),
  succeeded('succeeded'),
  failed('failed'),
  cancelled('cancelled');

  const SyncRunStatus(this.wire);

  final String wire;

  /// A run that has not finished yet.
  bool get active => this == queued || this == running;

  static SyncRunStatus fromWire(String wire) => values.firstWhere(
    (status) => status.wire == wire,
    orElse: () => SyncRunStatus.failed,
  );
}

/// What started a run (`SyncTrigger`). Unknown values count as [manual].
enum SyncTrigger {
  manual('manual'),
  schedule('schedule'),
  webhook('webhook'),
  test('test');

  const SyncTrigger(this.wire);

  final String wire;

  static SyncTrigger fromWire(String wire) => values.firstWhere(
    (trigger) => trigger.wire == wire,
    orElse: () => SyncTrigger.manual,
  );
}

/// State of a stored document (`KnowledgeDocumentState`). Unknown values count as [changed].
enum KnowledgeDocumentState {
  newDocument('new'),
  changed('changed'),
  extracted('extracted'),
  removed('removed');

  const KnowledgeDocumentState(this.wire);

  final String wire;

  static KnowledgeDocumentState fromWire(String wire) => values.firstWhere(
    (state) => state.wire == wire,
    orElse: () => KnowledgeDocumentState.changed,
  );
}

DateTime? _timestampOrNull(Object? value) => switch (value) {
  final String text when isIsoTimestamp(text) => parseIsoTimestamp(text),
  _ => null,
};

int _count(Object? value) => switch (value) {
  final int count when count >= 0 => count,
  final num count when count >= 0 => count.toInt(),
  _ => 0,
};

String? _textOrNull(Object? value) => switch (value) {
  final String text when text.isNotEmpty => text,
  _ => null,
};

/// One sync run of a source (`KnowledgeSyncRun`).
class KnowledgeSyncRun {
  const KnowledgeSyncRun({
    required this.id,
    required this.sourceId,
    required this.trigger,
    required this.status,
    required this.createdAt,
    required this.seen,
    required this.created,
    required this.changed,
    required this.unchanged,
    required this.removed,
    required this.truncated,
    this.hostName,
    this.startedAt,
    this.finishedAt,
    this.error,
    this.extractionJobNumber,
    this.extractionSkipped,
  });

  factory KnowledgeSyncRun.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'sourceId': String sourceId,
      'trigger': String trigger,
      'status': String status,
      'createdAt': String createdAt,
    }
        when isUuid(id) && isUuid(sourceId) && isIsoTimestamp(createdAt) =>
      KnowledgeSyncRun(
        id: id,
        sourceId: sourceId,
        trigger: SyncTrigger.fromWire(trigger),
        status: SyncRunStatus.fromWire(status),
        createdAt: parseIsoTimestamp(createdAt),
        hostName: _textOrNull(json['hostName']),
        startedAt: _timestampOrNull(json['startedAt']),
        finishedAt: _timestampOrNull(json['finishedAt']),
        seen: _count(json['seen']),
        created: _count(json['created']),
        changed: _count(json['changed']),
        unchanged: _count(json['unchanged']),
        removed: _count(json['removed']),
        truncated: json['truncated'] == true,
        error: _textOrNull(json['error']),
        extractionJobNumber: switch (json['extractionJobNumber']) {
          final int number => number,
          _ => null,
        },
        extractionSkipped: _textOrNull(json['extractionSkipped']),
      ),
    _ => throw ApiFormatException.shape('KnowledgeSyncRun'),
  };

  final String id;
  final String sourceId;
  final SyncTrigger trigger;
  final SyncRunStatus status;
  final String? hostName;
  final DateTime createdAt;
  final DateTime? startedAt;
  final DateTime? finishedAt;

  /// Documents delivered, and of those new, changed, unchanged (skipped) and removed.
  final int seen;
  final int created;
  final int changed;
  final int unchanged;
  final int removed;

  /// The run stopped at the limit of documents per sync.
  final bool truncated;
  final String? error;

  /// The extraction job this run started (`#12`), and why none was started.
  final int? extractionJobNumber;
  final String? extractionSkipped;

  /// When the run happened: start, otherwise creation.
  DateTime get at => finishedAt ?? startedAt ?? createdAt;
}

/// Cost brake of a source (`KnowledgeSourceLimits`).
class KnowledgeSourceLimits {
  const KnowledgeSourceLimits({
    required this.maxDocumentsPerSync,
    required this.maxExtractionJobsPerDay,
    required this.maxCharsPerDay,
  });

  factory KnowledgeSourceLimits.fromJson(Object? json) => switch (json) {
    {
      'maxDocumentsPerSync': int documents,
      'maxExtractionJobsPerDay': int jobs,
      'maxCharsPerDay': int chars,
    } =>
      KnowledgeSourceLimits(
        maxDocumentsPerSync: documents,
        maxExtractionJobsPerDay: jobs,
        maxCharsPerDay: chars,
      ),
    _ => throw ApiFormatException.shape('KnowledgeSourceLimits'),
  };

  final int maxDocumentsPerSync;

  /// 0 = documents are only stored, nothing is extracted.
  final int maxExtractionJobsPerDay;
  final int maxCharsPerDay;
}

/// What a source used today and in total (`KnowledgeSourceCounters`).
class KnowledgeSourceCounters {
  const KnowledgeSourceCounters({
    required this.extractionJobsToday,
    required this.charsToday,
    required this.documents,
    required this.pendingExtraction,
    required this.syncsTotal,
    required this.extractionJobsTotal,
  });

  factory KnowledgeSourceCounters.fromJson(Object? json) => switch (json) {
    {
      'extractionJobsToday': int jobsToday,
      'charsToday': int charsToday,
      'documents': int documents,
      'pendingExtraction': int pending,
    } =>
      KnowledgeSourceCounters(
        extractionJobsToday: jobsToday,
        charsToday: charsToday,
        documents: documents,
        pendingExtraction: pending,
        syncsTotal: _count(json['syncsTotal']),
        extractionJobsTotal: _count(json['extractionJobsTotal']),
      ),
    _ => throw ApiFormatException.shape('KnowledgeSourceCounters'),
  };

  final int extractionJobsToday;
  final int charsToday;
  final int documents;
  final int pendingExtraction;
  final int syncsTotal;
  final int extractionJobsTotal;
}

/// When a source syncs by itself (`ScheduleTrigger`): a fixed interval or a cron expression.
sealed class KnowledgeSchedule {
  const KnowledgeSchedule();

  /// `null` for no schedule or a kind this app does not know.
  static KnowledgeSchedule? fromJson(Object? json) => switch (json) {
    {'kind': 'interval', 'minutes': int minutes} when minutes > 0 =>
      KnowledgeIntervalSchedule(minutes),
    {'kind': 'cron', 'expression': String expression}
        when expression.trim().isNotEmpty =>
      KnowledgeCronSchedule(expression.trim()),
    _ => null,
  };
}

final class KnowledgeIntervalSchedule extends KnowledgeSchedule {
  const KnowledgeIntervalSchedule(this.minutes);

  final int minutes;
}

final class KnowledgeCronSchedule extends KnowledgeSchedule {
  const KnowledgeCronSchedule(this.expression);

  final String expression;
}

/// Product names of the bundled connectors, for a response without `connectorName`.
const Map<String, String> _connectorNames = {
  'sharepoint': 'SharePoint',
  'notion': 'Notion',
  'google-drive': 'Google Drive',
};

/// A source of a project: a connector with its settings (`ConnectorSource`). The app only reads sources; creating and
/// editing them stays in the web app. Secret values never arrive; only the settings the app shows are kept.
class ConnectorSource {
  const ConnectorSource({
    required this.id,
    required this.projectId,
    required this.connectorId,
    required this.connectorName,
    required this.name,
    required this.enabled,
    required this.limits,
    required this.counters,
    this.hostName,
    this.schedule,
    this.nextSyncAt,
    this.webhookEnabled = false,
    this.extractionAgentHandle,
    this.lastSync,
  });

  factory ConnectorSource.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'projectId': String projectId,
      'connectorId': String connectorId,
      'name': String name,
      'limits': final Object? limits,
      'counters': final Object? counters,
    }
        when isUuid(id) && isUuid(projectId) =>
      ConnectorSource(
        id: id,
        projectId: projectId,
        connectorId: connectorId,
        connectorName: switch (json['connectorName']) {
          final String name when name.isNotEmpty => name,
          _ => _connectorNames[connectorId] ?? connectorId,
        },
        name: name,
        enabled: json['enabled'] != false,
        hostName: _textOrNull(json['hostName']),
        schedule: KnowledgeSchedule.fromJson(json['schedule']),
        nextSyncAt: _timestampOrNull(json['nextSyncAt']),
        webhookEnabled: json['webhookEnabled'] == true,
        extractionAgentHandle: _textOrNull(json['extractionAgentHandle']),
        limits: KnowledgeSourceLimits.fromJson(limits),
        counters: KnowledgeSourceCounters.fromJson(counters),
        lastSync: switch (json['lastSync']) {
          null => null,
          final Object run => KnowledgeSyncRun.fromJson(run),
        },
      ),
    _ => throw ApiFormatException.shape('ConnectorSource'),
  };

  final String id;
  final String projectId;

  /// `confluence`, `jira`, `website`, `sharepoint`, `notion`, `google-drive`, `obsidian`, `mcp` or an approved
  /// external connector.
  final String connectorId;
  final String connectorName;
  final String name;
  final bool enabled;
  final String? hostName;
  final KnowledgeSchedule? schedule;
  final DateTime? nextSyncAt;
  final bool webhookEnabled;
  final String? extractionAgentHandle;
  final KnowledgeSourceLimits limits;
  final KnowledgeSourceCounters counters;
  final KnowledgeSyncRun? lastSync;

  /// A sync of this source runs or waits for a host right now.
  bool get syncing => lastSync?.status.active ?? false;
}

/// Response of `GET .../knowledge/sources` (`KnowledgeSourceListResponse`); only the sources are read.
List<ConnectorSource> connectorSourcesFromJson(Object? json) => switch (json) {
  {'sources': List<Object?> sources} => [
    for (final source in sources) ConnectorSource.fromJson(source),
  ],
  _ => throw ApiFormatException.shape('KnowledgeSourceListResponse'),
};

/// Response of `GET .../sources/:id/runs` (`KnowledgeSyncRunListResponse`).
List<KnowledgeSyncRun> syncRunsFromJson(Object? json) => switch (json) {
  {'runs': List<Object?> runs} => [
    for (final run in runs) KnowledgeSyncRun.fromJson(run),
  ],
  _ => throw ApiFormatException.shape('KnowledgeSyncRunListResponse'),
};

/// A stored document of a source in lists and search results (`KnowledgeDocumentSummary`).
class KnowledgeDocumentSummary {
  const KnowledgeDocumentSummary({
    required this.id,
    required this.sourceId,
    required this.sourceName,
    required this.externalId,
    required this.title,
    required this.mime,
    required this.changedAt,
    required this.chars,
    required this.state,
    this.url,
    this.sourceUpdatedAt,
    this.snippet,
  });

  factory KnowledgeDocumentSummary.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'sourceId': String sourceId,
      'title': String title,
      'changedAt': String changedAt,
      'state': String state,
    }
        when isUuid(id) && isUuid(sourceId) && isIsoTimestamp(changedAt) =>
      KnowledgeDocumentSummary(
        id: id,
        sourceId: sourceId,
        sourceName: switch (json['sourceName']) {
          final String name => name,
          _ => '',
        },
        externalId: switch (json['externalId']) {
          final String id => id,
          _ => '',
        },
        title: title,
        url: _textOrNull(json['url']),
        mime: switch (json['mime']) {
          final String mime when mime.isNotEmpty => mime,
          _ => 'text/markdown',
        },
        sourceUpdatedAt: _timestampOrNull(json['sourceUpdatedAt']),
        changedAt: parseIsoTimestamp(changedAt),
        chars: _count(json['chars']),
        state: KnowledgeDocumentState.fromWire(state),
        snippet: _textOrNull(json['snippet']),
      ),
    _ => throw ApiFormatException.shape('KnowledgeDocumentSummary'),
  };

  final String id;
  final String sourceId;
  final String sourceName;

  /// ID of the document in the source system; with the source ID it forms the reference of entries (`sourceId:externalId`).
  final String externalId;
  final String title;

  /// Address of the original in the source system.
  final String? url;
  final String mime;
  final DateTime? sourceUpdatedAt;

  /// How entries name the document as their source (`sourceId:externalId`).
  String get ref => '$sourceId:$externalId';

  /// When hello-orca saw the content change.
  final DateTime changedAt;
  final int chars;
  final KnowledgeDocumentState state;

  /// Search hit: the best matching passage.
  final String? snippet;
}

/// A link a document names (`DocumentLink`).
class KnowledgeDocumentLink {
  const KnowledgeDocumentLink({
    required this.kind,
    required this.target,
    this.title,
    this.url,
  });

  static KnowledgeDocumentLink? tryParse(Object? json) => switch (json) {
    {'target': String target} => KnowledgeDocumentLink(
      kind: switch (json['kind']) {
        final String kind => kind,
        _ => 'link',
      },
      target: target,
      title: _textOrNull(json['title']),
      url: _textOrNull(json['url']),
    ),
    _ => null,
  };

  final String kind;
  final String target;
  final String? title;
  final String? url;
}

/// A document with its text (`KnowledgeDocumentDetail`).
class KnowledgeDocumentDetail {
  const KnowledgeDocumentDetail({
    required this.summary,
    required this.content,
    required this.labels,
    required this.links,
    required this.extra,
    this.extractedAt,
  });

  factory KnowledgeDocumentDetail.fromJson(Object? json) => switch (json) {
    {'content': String content} => KnowledgeDocumentDetail(
      summary: KnowledgeDocumentSummary.fromJson(json),
      content: content,
      labels: switch (json['metadata']) {
        {'labels': List<Object?> labels} => [
          for (final label in labels)
            if (label is String && label.isNotEmpty) label,
        ],
        _ => const <String>[],
      },
      links: switch (json['metadata']) {
        {'links': List<Object?> links} => [
          for (final link in links) ?KnowledgeDocumentLink.tryParse(link),
        ],
        _ => const <KnowledgeDocumentLink>[],
      },
      extra: switch (json['metadata']) {
        {'extra': Map<String, Object?> extra} => {
          for (final MapEntry(:key, :value) in extra.entries)
            if (value is String && value.isNotEmpty) key: value,
        },
        _ => const <String, String>{},
      },
      extractedAt: _timestampOrNull(json['extractedAt']),
    ),
    _ => throw ApiFormatException.shape('KnowledgeDocumentDetail'),
  };

  final KnowledgeDocumentSummary summary;

  /// Raw text, Markdown or plain.
  final String content;
  final List<String> labels;
  final List<KnowledgeDocumentLink> links;

  /// More facts as text: status, type, space, author …
  final Map<String, String> extra;
  final DateTime? extractedAt;
}

/// Response of `GET .../knowledge/documents` (`KnowledgeDocumentListResponse`).
class KnowledgeDocumentListResponse {
  const KnowledgeDocumentListResponse({
    required this.documents,
    required this.total,
  });

  factory KnowledgeDocumentListResponse.fromJson(Object? json) =>
      switch (json) {
        {'documents': List<Object?> documents, 'total': int total} =>
          KnowledgeDocumentListResponse(
            documents: documents
                .map(KnowledgeDocumentSummary.fromJson)
                .toList(),
            total: total,
          ),
        _ => throw ApiFormatException.shape('KnowledgeDocumentListResponse'),
      };

  final List<KnowledgeDocumentSummary> documents;
  final int total;
}

/// Longest interval of the knowledge maintenance in days (`MAINTENANCE_INTERVAL_DAYS_MAX`).
const int maintenanceIntervalDaysMax = 90;

/// Settings of the knowledge maintenance of a project (`KnowledgeMaintenanceSettings`).
class KnowledgeMaintenance {
  const KnowledgeMaintenance({
    required this.enabled,
    required this.intervalDays,
    required this.flaggedCount,
    this.lastRunAt,
    this.lastJobNumber,
  });

  factory KnowledgeMaintenance.fromJson(Object? json) => switch (json) {
    {'enabled': bool enabled, 'intervalDays': int days} => KnowledgeMaintenance(
      enabled: enabled,
      intervalDays: days.clamp(1, maintenanceIntervalDaysMax),
      flaggedCount: _count(json['flaggedCount']),
      lastRunAt: _timestampOrNull(json['lastRunAt']),
      lastJobNumber: switch (json['lastJobNumber']) {
        final int number => number,
        _ => null,
      },
    ),
    _ => throw ApiFormatException.shape('KnowledgeMaintenanceSettings'),
  };

  final bool enabled;
  final int intervalDays;

  /// Entries flagged as probably outdated that wait for a person.
  final int flaggedCount;
  final DateTime? lastRunAt;
  final int? lastJobNumber;
}

/// Response of `POST .../knowledge/maintenance/run` (`KnowledgeMaintenanceRunResponse`).
class KnowledgeMaintenanceRun {
  const KnowledgeMaintenanceRun({
    required this.jobNumber,
    required this.candidates,
  });

  factory KnowledgeMaintenanceRun.fromJson(Object? json) => switch (json) {
    {'candidates': int candidates} => KnowledgeMaintenanceRun(
      jobNumber: switch (json['jobNumber']) {
        final int number => number,
        _ => null,
      },
      candidates: candidates,
    ),
    _ => throw ApiFormatException.shape('KnowledgeMaintenanceRunResponse'),
  };

  /// The job that checks the entries; `null` if there was nothing to check.
  final int? jobNumber;
  final int candidates;
}
