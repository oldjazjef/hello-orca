import 'dart:typed_data';

import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/knowledge_health.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';

/// What the knowledge screens need from the server, for one project. The screens only know this interface, so tests
/// can replace it.
abstract interface class KnowledgeRepository {
  /// The day (`2026-03-01`) whose state [list], [detail] and [graph] show; `null` = today.
  String? get asOf;

  /// The same knowledge as it was at the end of [day] (read only).
  KnowledgeRepository at(String day);

  /// Score, parts and history of the project's own base (today).
  Future<KnowledgeHealth> health();

  /// The knowledge as a ZIP for Obsidian (owners and admins).
  Future<Uint8List> exportZip();

  /// One page of the entries the project sees. Without [status] all statuses.
  Future<KnowledgeListResponse> list({
    String query = '',
    KnowledgeKind? kind,
    KnowledgeStatus? status,
    KnowledgeScopeFilter scope = KnowledgeScopeFilter.all,
    int offset = 0,
  });

  Future<KnowledgeEntryDetail> detail(String entryId);

  Future<void> approve(String entryId);

  Future<void> reject(String entryId, String reason);

  Future<BulkApproveResult> bulkApprove(List<String> ids);

  /// Proposed entries of the project's own base.
  Future<int> reviewCount();

  /// Settings of the project; tells who may review.
  Future<KnowledgeSettings> settings();

  /// Graph with metrics (density, gaps, contradictions, stale entries, bridges).
  Future<KnowledgeGraph> graph();

  /// The requirements, each open, implemented or tested.
  Future<KnowledgeCoverage> coverage();

  /// Chain from requirement to test around an entry.
  Future<KnowledgeTrace> trace(String entryId);

  /// Starts the briefing job.
  Future<KnowledgeBriefingJob> briefing();

  /// Entries of other bases that fit this (new) project.
  Future<List<KnowledgeStarterSuggestion>> starterSuggestions();

  /// Copies the chosen entries into the project.
  Future<KnowledgeStarterResult> applyStarter(List<String> entryIds);

  /// The sources (connectors) of the project with status, counters and last sync.
  Future<List<ConnectorSource>> sources();

  /// Starts a sync of a source (owners and admins).
  Future<void> syncSource(String sourceId);

  /// The sync runs of a source, newest first.
  Future<List<KnowledgeSyncRun>> sourceRuns(String sourceId);

  /// One page of the stored documents, optionally of one source and with a search text.
  Future<KnowledgeDocumentListResponse> documents({
    String? sourceId,
    String query = '',
    int offset = 0,
  });

  /// A document with its text.
  Future<KnowledgeDocumentDetail> document(String documentId);

  /// Settings and last run of the knowledge maintenance.
  Future<KnowledgeMaintenance> maintenance();

  /// Switches the maintenance on or off and sets the interval (owners and admins).
  Future<KnowledgeMaintenance> updateMaintenance({
    bool? enabled,
    int? intervalDays,
  });

  /// Checks the entries now (owners and admins).
  Future<KnowledgeMaintenanceRun> runMaintenance();
}

/// [KnowledgeRepository] over the HTTP API.
class ApiKnowledgeRepository implements KnowledgeRepository {
  const ApiKnowledgeRepository({
    required this.api,
    required this.workspaceId,
    required this.projectId,
    this.pageSize = 30,
    this.asOf,
  });

  final OrcaApiClient api;
  final String workspaceId;
  final String projectId;
  final int pageSize;

  @override
  final String? asOf;

  @override
  KnowledgeRepository at(String day) => ApiKnowledgeRepository(
    api: api,
    workspaceId: workspaceId,
    projectId: projectId,
    pageSize: pageSize,
    asOf: day,
  );

  @override
  Future<KnowledgeHealth> health() =>
      api.getKnowledgeHealth(workspaceId, projectId);

  @override
  Future<Uint8List> exportZip() => api.exportKnowledge(workspaceId, projectId);

  @override
  Future<KnowledgeListResponse> list({
    String query = '',
    KnowledgeKind? kind,
    KnowledgeStatus? status,
    KnowledgeScopeFilter scope = KnowledgeScopeFilter.all,
    int offset = 0,
  }) => api.listKnowledge(
    workspaceId,
    projectId,
    query: query,
    kind: kind,
    status: status,
    scope: scope,
    limit: pageSize,
    offset: offset,
    asOf: asOf,
  );

  @override
  Future<KnowledgeEntryDetail> detail(String entryId) =>
      api.getKnowledge(workspaceId, projectId, entryId, asOf: asOf);

  @override
  Future<void> approve(String entryId) =>
      api.approveKnowledge(workspaceId, projectId, entryId);

  @override
  Future<void> reject(String entryId, String reason) =>
      api.rejectKnowledge(workspaceId, projectId, entryId, reason: reason);

  @override
  Future<BulkApproveResult> bulkApprove(List<String> ids) =>
      api.bulkApproveKnowledge(workspaceId, projectId, ids);

  @override
  Future<int> reviewCount() => api.knowledgeReviewCount(workspaceId, projectId);

  @override
  Future<KnowledgeSettings> settings() =>
      api.getKnowledgeSettings(workspaceId, projectId);

  @override
  Future<KnowledgeGraph> graph() =>
      api.getKnowledgeGraph(workspaceId, projectId, asOf: asOf);

  @override
  Future<KnowledgeCoverage> coverage() =>
      api.getKnowledgeCoverage(workspaceId, projectId);

  @override
  Future<KnowledgeTrace> trace(String entryId) =>
      api.getKnowledgeTrace(workspaceId, projectId, entryId);

  @override
  Future<KnowledgeBriefingJob> briefing() =>
      api.startKnowledgeBriefing(workspaceId, projectId);

  @override
  Future<List<KnowledgeStarterSuggestion>> starterSuggestions() =>
      api.knowledgeStarterSuggestions(workspaceId, projectId);

  @override
  Future<KnowledgeStarterResult> applyStarter(List<String> entryIds) =>
      api.applyKnowledgeStarter(workspaceId, projectId, entryIds);

  @override
  Future<List<ConnectorSource>> sources() =>
      api.listKnowledgeSources(workspaceId, projectId);

  @override
  Future<void> syncSource(String sourceId) =>
      api.syncKnowledgeSource(workspaceId, projectId, sourceId);

  @override
  Future<List<KnowledgeSyncRun>> sourceRuns(String sourceId) =>
      api.listKnowledgeSourceRuns(workspaceId, projectId, sourceId);

  @override
  Future<KnowledgeDocumentListResponse> documents({
    String? sourceId,
    String query = '',
    int offset = 0,
  }) => api.listKnowledgeDocuments(
    workspaceId,
    projectId,
    sourceId: sourceId,
    query: query,
    limit: pageSize,
    offset: offset,
  );

  @override
  Future<KnowledgeDocumentDetail> document(String documentId) =>
      api.getKnowledgeDocument(workspaceId, projectId, documentId);

  @override
  Future<KnowledgeMaintenance> maintenance() =>
      api.getKnowledgeMaintenance(workspaceId, projectId);

  @override
  Future<KnowledgeMaintenance> updateMaintenance({
    bool? enabled,
    int? intervalDays,
  }) => api.updateKnowledgeMaintenance(
    workspaceId,
    projectId,
    enabled: enabled,
    intervalDays: intervalDays,
  );

  @override
  Future<KnowledgeMaintenanceRun> runMaintenance() =>
      api.runKnowledgeMaintenance(workspaceId, projectId);
}
