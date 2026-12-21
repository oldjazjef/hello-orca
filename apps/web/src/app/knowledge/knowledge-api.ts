import { HttpClient, HttpParams } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import {
  type AnswerKnowledgeHintRequest,
  BulkApproveKnowledgeResponse,
  KnowledgeBriefingJobResponse,
  KnowledgeCoverage,
  KnowledgeGraphResponse,
  KnowledgeHealth,
  KnowledgeHint,
  KnowledgeStarterResponse,
  KnowledgeStarterSuggestionsResponse,
  KnowledgeTrace,
  type CreateKnowledgeEntryRequestInput,
  type KnowledgeEdgeKind,
  KnowledgeEntryDetail,
  type KnowledgeFromMessageRequestInput,
  KnowledgeListResponse,
  type KnowledgeScopeFilter,
  KnowledgeReviewCountResponse,
  KnowledgeScanResponse,
  KnowledgeSettings,
  type KnowledgeKind,
  type KnowledgeStatus,
  type UpdateKnowledgeEntryRequest,
  type UpdateKnowledgeSettingsRequest,
} from "@orca/protocol";
import { map, type Observable, switchMap } from "rxjs";

/** Which knowledge base a view works on: a project's (with everything it sees), the workspace's or the instance's. */
export type KnowledgeBase = (
  | { readonly kind: "project"; readonly workspaceId: string; readonly projectId: string }
  | { readonly kind: "workspace"; readonly workspaceId: string }
  | { readonly kind: "instance" }
) & {
  /** Time travel: list, graph and entries as of the end of this day (`YYYY-MM-DD`). */
  readonly asOf?: string;
};

/** Search and filters of a list request. */
export interface KnowledgeQuery {
  readonly q?: string;
  readonly kind?: KnowledgeKind;
  readonly status?: KnowledgeStatus;
  readonly scope?: KnowledgeScopeFilter;
  readonly limit?: number;
  readonly offset?: number;
}

/** Filters of a graph request; `since` and `until` are the time window over the creation date of the entries. */
export interface KnowledgeGraphFilters {
  readonly kind?: KnowledgeKind;
  readonly status?: KnowledgeStatus;
  readonly scope?: KnowledgeScopeFilter;
  readonly since?: string;
  readonly until?: string;
}

/** URL of a base's knowledge routes (`…/knowledge`). */
export function knowledgePath(base: KnowledgeBase): string {
  switch (base.kind) {
    case "project":
      return `/api/workspaces/${base.workspaceId}/projects/${base.projectId}/knowledge`;
    case "workspace":
      return `/api/workspaces/${base.workspaceId}/knowledge`;
    case "instance":
      return "/api/knowledge";
  }
}

function asOfParams(base: KnowledgeBase): HttpParams {
  return base.asOf === undefined ? new HttpParams() : new HttpParams().set("asOf", base.asOf);
}

/** Download URL of the Obsidian vault of a base. */
export function knowledgeExportUrl(base: KnowledgeBase, includeProposed: boolean): string {
  return `${knowledgePath(base)}/export.zip${includeProposed ? "?includeProposed=true" : ""}`;
}

function paramsOf(query: KnowledgeQuery, base: KnowledgeBase): HttpParams {
  let params = asOfParams(base);
  const q = query.q?.trim();
  if (q !== undefined && q !== "") {
    params = params.set("q", q);
  }
  if (query.kind !== undefined) {
    params = params.set("kind", query.kind);
  }
  if (query.status !== undefined) {
    params = params.set("status", query.status);
  }
  if (query.scope !== undefined && base.kind === "project") {
    params = params.set("scope", query.scope);
  }
  if (query.limit !== undefined) {
    params = params.set("limit", String(query.limit));
  }
  if (query.offset !== undefined && query.offset > 0) {
    params = params.set("offset", String(query.offset));
  }
  return params;
}

/**
 * Typed access to the knowledge routes of a project, a workspace and the instance. Responses are validated with the
 * Zod schemas from `@orca/protocol`. Merge, promote, relations and bulk approval exist for projects only.
 */
@Injectable({ providedIn: "root" })
export class KnowledgeApi {
  private readonly http = inject(HttpClient);

  list(base: KnowledgeBase, query: KnowledgeQuery = {}): Observable<KnowledgeListResponse> {
    return this.http.get<unknown>(knowledgePath(base), { params: paramsOf(query, base) }).pipe(map((body) => KnowledgeListResponse.parse(body)));
  }

  get(base: KnowledgeBase, entryId: string): Observable<KnowledgeEntryDetail> {
    return this.http.get<unknown>(`${knowledgePath(base)}/${entryId}`, { params: asOfParams(base) }).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  create(base: KnowledgeBase, request: CreateKnowledgeEntryRequestInput): Observable<KnowledgeEntryDetail> {
    return this.http.post<unknown>(knowledgePath(base), request).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  update(base: KnowledgeBase, entryId: string, request: UpdateKnowledgeEntryRequest): Observable<KnowledgeEntryDetail> {
    return this.http.put<unknown>(`${knowledgePath(base)}/${entryId}`, request).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  approve(base: KnowledgeBase, entryId: string): Observable<KnowledgeEntryDetail> {
    return this.http.post<unknown>(`${knowledgePath(base)}/${entryId}/approve`, {}).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  /** Approves with changes in one step (projects); workspace and instance bases save the changes first, then approve. */
  approveWithEdit(base: KnowledgeBase, entryId: string, request: UpdateKnowledgeEntryRequest): Observable<KnowledgeEntryDetail> {
    if (base.kind === "project") {
      return this.http.post<unknown>(`${knowledgePath(base)}/${entryId}/approve-with-edit`, request).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
    }
    return this.update(base, entryId, request).pipe(switchMap(() => this.approve(base, entryId)));
  }

  reject(base: KnowledgeBase, entryId: string, reason: string): Observable<KnowledgeEntryDetail> {
    return this.http.post<unknown>(`${knowledgePath(base)}/${entryId}/reject`, { reason }).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  merge(base: KnowledgeBase, entryId: string, intoEntryId: string): Observable<KnowledgeEntryDetail> {
    return this.http.post<unknown>(`${knowledgePath(base)}/${entryId}/merge`, { intoEntryId }).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  promote(base: KnowledgeBase, entryId: string, to: "workspace" | "instance"): Observable<KnowledgeEntryDetail> {
    return this.http.post<unknown>(`${knowledgePath(base)}/${entryId}/promote`, { to }).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  addEdge(base: KnowledgeBase, entryId: string, toId: string, kind: KnowledgeEdgeKind): Observable<KnowledgeEntryDetail> {
    return this.http.post<unknown>(`${knowledgePath(base)}/${entryId}/edges`, { toId, kind }).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  removeEdge(base: KnowledgeBase, entryId: string, edgeId: string): Observable<KnowledgeEntryDetail> {
    return this.http.delete<unknown>(`${knowledgePath(base)}/${entryId}/edges/${edgeId}`).pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  bulkApprove(base: KnowledgeBase, ids: readonly string[]): Observable<BulkApproveKnowledgeResponse> {
    return this.http.post<unknown>(`${knowledgePath(base)}/bulk-approve`, { ids }).pipe(map((body) => BulkApproveKnowledgeResponse.parse(body)));
  }

  fromMessage(workspaceId: string, projectId: string, request: KnowledgeFromMessageRequestInput): Observable<KnowledgeEntryDetail> {
    return this.http
      .post<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/from-message`, request)
      .pipe(map((body) => KnowledgeEntryDetail.parse(body)));
  }

  reviewCount(workspaceId: string, projectId: string): Observable<KnowledgeReviewCountResponse> {
    return this.http
      .get<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/review-count`)
      .pipe(map((body) => KnowledgeReviewCountResponse.parse(body)));
  }

  getSettings(workspaceId: string, projectId: string): Observable<KnowledgeSettings> {
    return this.http.get<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/settings`).pipe(map((body) => KnowledgeSettings.parse(body)));
  }

  updateSettings(workspaceId: string, projectId: string, request: UpdateKnowledgeSettingsRequest): Observable<KnowledgeSettings> {
    return this.http
      .put<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/settings`, request)
      .pipe(map((body) => KnowledgeSettings.parse(body)));
  }

  scan(workspaceId: string, projectId: string): Observable<KnowledgeScanResponse> {
    return this.http.post<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/scan`, {}).pipe(map((body) => KnowledgeScanResponse.parse(body)));
  }

  /** The graph (nodes, edges, metrics) of a base; for a project everything it sees. */
  graph(base: KnowledgeBase, filters: KnowledgeGraphFilters = {}): Observable<KnowledgeGraphResponse> {
    let params = asOfParams(base);
    for (const [key, value] of Object.entries(filters)) {
      if (typeof value === "string" && value !== "" && !(key === "scope" && base.kind !== "project")) {
        params = params.set(key, value);
      }
    }
    return this.http.get<unknown>(`${knowledgePath(base)}/graph`, { params }).pipe(map((body) => KnowledgeGraphResponse.parse(body)));
  }

  /** The health score of a project or a workspace, with its history. */
  health(base: KnowledgeBase): Observable<KnowledgeHealth> {
    return this.http.get<unknown>(`${knowledgePath(base)}/health`).pipe(map((body) => KnowledgeHealth.parse(body)));
  }

  trace(workspaceId: string, projectId: string, entryId: string): Observable<KnowledgeTrace> {
    return this.http.get<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/${entryId}/trace`).pipe(map((body) => KnowledgeTrace.parse(body)));
  }

  coverage(workspaceId: string, projectId: string): Observable<KnowledgeCoverage> {
    return this.http.get<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/coverage`).pipe(map((body) => KnowledgeCoverage.parse(body)));
  }

  answerHint(workspaceId: string, projectId: string, hintId: string, request: AnswerKnowledgeHintRequest): Observable<KnowledgeHint> {
    return this.http.post<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/hints/${hintId}/answer`, request).pipe(map((body) => KnowledgeHint.parse(body)));
  }

  starterSuggestions(workspaceId: string, projectId: string): Observable<KnowledgeStarterSuggestionsResponse> {
    return this.http
      .get<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/starter-suggestions`)
      .pipe(map((body) => KnowledgeStarterSuggestionsResponse.parse(body)));
  }

  starter(workspaceId: string, projectId: string, entryIds: readonly string[]): Observable<KnowledgeStarterResponse> {
    return this.http.post<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/starter`, { entryIds }).pipe(map((body) => KnowledgeStarterResponse.parse(body)));
  }

  briefing(workspaceId: string, projectId: string): Observable<KnowledgeBriefingJobResponse> {
    return this.http.post<unknown>(`${knowledgePath({ kind: "project", workspaceId, projectId })}/briefing`, {}).pipe(map((body) => KnowledgeBriefingJobResponse.parse(body)));
  }
}

