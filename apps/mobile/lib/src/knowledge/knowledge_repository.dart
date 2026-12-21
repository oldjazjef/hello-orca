import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';

/// What the knowledge screens need from the server, for one project. The screens only know this interface, so tests
/// can replace it.
abstract interface class KnowledgeRepository {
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
}

/// [KnowledgeRepository] over the HTTP API.
class ApiKnowledgeRepository implements KnowledgeRepository {
  const ApiKnowledgeRepository({
    required this.api,
    required this.workspaceId,
    required this.projectId,
    this.pageSize = 30,
  });

  final OrcaApiClient api;
  final String workspaceId;
  final String projectId;
  final int pageSize;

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
  );

  @override
  Future<KnowledgeEntryDetail> detail(String entryId) =>
      api.getKnowledge(workspaceId, projectId, entryId);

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
      api.getKnowledgeGraph(workspaceId, projectId);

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
}
