import { HttpClient, HttpParams } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import {
  type ApproveConnectorRequestInput,
  ConnectorInfo,
  ConnectorListResponse,
  ConnectorSource,
  type CreateKnowledgeSourceRequestInput,
  KnowledgeDocumentDetail,
  KnowledgeDocumentListResponse,
  type KnowledgeDocumentState,
  KnowledgeEntryDetail,
  type KnowledgeFromBoardElementRequestInput,
  KnowledgeMaintenanceRunResponse,
  KnowledgeMaintenanceSettings,
  KnowledgeSourceListResponse,
  KnowledgeSourceSaved,
  KnowledgeSourceTestResponse,
  KnowledgeSyncRun,
  KnowledgeSyncRunListResponse,
  type UpdateKnowledgeMaintenanceRequest,
  type UpdateKnowledgeSourceRequest,
} from "@orca/protocol";
import { map, type Observable } from "rxjs";
import { knowledgePath } from "./knowledge-api";

/** Filters of a document list request. */
export interface DocumentQuery {
  readonly sourceId?: string;
  readonly q?: string;
  readonly state?: KnowledgeDocumentState;
  readonly limit?: number;
  readonly offset?: number;
}

/**
 * Typed access to the connector routes (stage 3): sources, runs, documents, maintenance and the board link of a project,
 * and the connector catalogue of the instance (instance admins approve and revoke external connectors).
 */
@Injectable({ providedIn: "root" })
export class KnowledgeConnectorsApi {
  private readonly http = inject(HttpClient);

  private base(workspaceId: string, projectId: string): string {
    return knowledgePath({ kind: "project", workspaceId, projectId });
  }

  listSources(workspaceId: string, projectId: string): Observable<KnowledgeSourceListResponse> {
    return this.http.get<unknown>(`${this.base(workspaceId, projectId)}/sources`).pipe(map((body) => KnowledgeSourceListResponse.parse(body)));
  }

  createSource(workspaceId: string, projectId: string, request: CreateKnowledgeSourceRequestInput): Observable<KnowledgeSourceSaved> {
    return this.http.post<unknown>(`${this.base(workspaceId, projectId)}/sources`, request).pipe(map((body) => KnowledgeSourceSaved.parse(body)));
  }

  getSource(workspaceId: string, projectId: string, sourceId: string): Observable<ConnectorSource> {
    return this.http.get<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}`).pipe(map((body) => ConnectorSource.parse(body)));
  }

  /** The server answers with the source (and the webhook token if the webhook was switched on by this change). */
  updateSource(workspaceId: string, projectId: string, sourceId: string, request: UpdateKnowledgeSourceRequest): Observable<KnowledgeSourceSaved> {
    return this.http.put<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}`, request).pipe(map((body) => toSaved(body)));
  }

  deleteSource(workspaceId: string, projectId: string, sourceId: string): Observable<void> {
    return this.http.delete<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}`).pipe(map(() => undefined));
  }

  testSource(workspaceId: string, projectId: string, sourceId: string): Observable<KnowledgeSourceTestResponse> {
    return this.http.post<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}/test`, {}).pipe(map((body) => KnowledgeSourceTestResponse.parse(body)));
  }

  syncSource(workspaceId: string, projectId: string, sourceId: string): Observable<KnowledgeSyncRun> {
    return this.http.post<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}/sync`, {}).pipe(map((body) => KnowledgeSyncRun.parse(body)));
  }

  listRuns(workspaceId: string, projectId: string, sourceId: string): Observable<KnowledgeSyncRunListResponse> {
    return this.http.get<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}/runs`).pipe(map((body) => KnowledgeSyncRunListResponse.parse(body)));
  }

  cancelRun(workspaceId: string, projectId: string, sourceId: string, runId: string): Observable<void> {
    return this.http.post<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}/runs/${runId}/cancel`, {}).pipe(map(() => undefined));
  }

  /** A new webhook token; it is in this response only. */
  rotateWebhookToken(workspaceId: string, projectId: string, sourceId: string): Observable<KnowledgeSourceSaved> {
    return this.http.post<unknown>(`${this.base(workspaceId, projectId)}/sources/${sourceId}/webhook-token`, {}).pipe(map((body) => KnowledgeSourceSaved.parse(body)));
  }

  listDocuments(workspaceId: string, projectId: string, query: DocumentQuery = {}): Observable<KnowledgeDocumentListResponse> {
    let params = new HttpParams();
    const q = query.q?.trim();
    if (query.sourceId !== undefined) {
      params = params.set("sourceId", query.sourceId);
    }
    if (q !== undefined && q !== "") {
      params = params.set("q", q);
    }
    if (query.state !== undefined) {
      params = params.set("state", query.state);
    }
    if (query.limit !== undefined) {
      params = params.set("limit", String(query.limit));
    }
    if (query.offset !== undefined && query.offset > 0) {
      params = params.set("offset", String(query.offset));
    }
    return this.http.get<unknown>(`${this.base(workspaceId, projectId)}/documents`, { params }).pipe(map((body) => KnowledgeDocumentListResponse.parse(body)));
  }

  getDocument(workspaceId: string, projectId: string, documentId: string): Observable<KnowledgeDocumentDetail> {
    return this.http.get<unknown>(`${this.base(workspaceId, projectId)}/documents/${documentId}`).pipe(map((body) => KnowledgeDocumentDetail.parse(body)));
  }

  getMaintenance(workspaceId: string, projectId: string): Observable<KnowledgeMaintenanceSettings> {
    return this.http.get<unknown>(`${this.base(workspaceId, projectId)}/maintenance`).pipe(map((body) => KnowledgeMaintenanceSettings.parse(body)));
  }

  updateMaintenance(workspaceId: string, projectId: string, request: UpdateKnowledgeMaintenanceRequest): Observable<KnowledgeMaintenanceSettings> {
    return this.http.put<unknown>(`${this.base(workspaceId, projectId)}/maintenance`, request).pipe(map((body) => KnowledgeMaintenanceSettings.parse(body)));
  }

  runMaintenance(workspaceId: string, projectId: string): Observable<KnowledgeMaintenanceRunResponse> {
    return this.http.post<unknown>(`${this.base(workspaceId, projectId)}/maintenance/run`, {}).pipe(map((body) => KnowledgeMaintenanceRunResponse.parse(body)));
  }

  /** Creates an entry (source kind `board`) from a note or text of a board. */
  fromBoardElement(workspaceId: string, projectId: string, request: KnowledgeFromBoardElementRequestInput): Observable<KnowledgeEntryDetail> {
    return this.http.post<unknown>(`${this.base(workspaceId, projectId)}/from-board-element`, request).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  // ---------------------------------------------------------------- Instance (admins)

  listConnectors(): Observable<ConnectorListResponse> {
    return this.http.get<unknown>("/api/knowledge/connectors").pipe(map((body) => ConnectorListResponse.parse(body)));
  }

  approveConnector(request: ApproveConnectorRequestInput): Observable<ConnectorInfo> {
    return this.http.post<unknown>("/api/knowledge/connectors/approve", request).pipe(map((body) => ConnectorInfo.parse(body)));
  }

  revokeConnector(connectorId: string): Observable<void> {
    return this.http.delete<unknown>(`/api/knowledge/connectors/${encodeURIComponent(connectorId)}`).pipe(map(() => undefined));
  }
}

/** The update route answers with `{source, webhookToken}`; tolerate a bare source as well. */
function toSaved(body: unknown): KnowledgeSourceSaved {
  const saved = KnowledgeSourceSaved.safeParse(body);
  return saved.success ? saved.data : { source: ConnectorSource.parse(body), webhookToken: null };
}
