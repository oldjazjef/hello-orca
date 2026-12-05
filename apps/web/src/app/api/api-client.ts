import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import {
  AcceptInvitationResponse,
  type AddRepositoryRequestInput,
  type CreateInvitationRequestInput,
  CreateInvitationResponse,
  CreateRegistrationTokenResponse,
  type CreateProjectRequestInput,
  HealthResponse,
  Host,
  HostListResponse,
  Invitation,
  InvitationListResponse,
  InvitationPreview,
  type InvitationRegistrationInput,
  type LoginRequest,
  LogoutResponse,
  OkResponse,
  Project,
  ProjectDetail,
  ProjectListResponse,
  Repository,
  Runner,
  RunnerListResponse,
  type RunnerPolicy,
  type SetupRequestInput,
  SetupStatus,
  type UpdateHostRequest,
  UserProfile,
  WorkspaceDetail,
  WorkspaceListResponse,
  WorkspaceMember,
  type WorkspaceRole,
  WorkspaceSummary,
} from "@orca/protocol";
import { map, type Observable } from "rxjs";

/**
 * Typisierter Zugriff auf die Orca-API. Antworten werden zur Laufzeit mit den
 * Zod-Schemas aus `@orca/protocol` validiert; ungültige Antworten führen zu einem Fehler.
 * Verändernde Anfragen senden immer einen JSON-Body (der Server verlangt `application/json`).
 */
@Injectable({ providedIn: "root" })
export class ApiClient {
  private readonly http = inject(HttpClient);

  /** `GET /api/health`. Bei HTTP-Fehlern (z. B. 503) oder ungültigem Body kommt ein Fehler. */
  getHealth(): Observable<HealthResponse> {
    return this.http.get<unknown>("/api/health").pipe(map((body) => HealthResponse.parse(body)));
  }

  getSetupStatus(): Observable<SetupStatus> {
    return this.http.get<unknown>("/api/setup/status").pipe(map((body) => SetupStatus.parse(body)));
  }

  /** `POST /api/setup`: schliesst die Einrichtung ab und meldet den neuen Admin an. */
  completeSetup(request: SetupRequestInput): Observable<UserProfile> {
    return this.http.post<unknown>("/api/setup", request).pipe(map((body) => UserProfile.parse(body)));
  }

  login(request: LoginRequest): Observable<UserProfile> {
    return this.http.post<unknown>("/api/auth/login", request).pipe(map((body) => UserProfile.parse(body)));
  }

  logout(): Observable<LogoutResponse> {
    return this.http.post<unknown>("/api/auth/logout", {}).pipe(map((body) => LogoutResponse.parse(body)));
  }

  logoutAll(): Observable<LogoutResponse> {
    return this.http.post<unknown>("/api/auth/logout-all", {}).pipe(map((body) => LogoutResponse.parse(body)));
  }

  getMe(): Observable<UserProfile> {
    return this.http.get<unknown>("/api/auth/me").pipe(map((body) => UserProfile.parse(body)));
  }

  getWorkspaces(): Observable<WorkspaceListResponse> {
    return this.http.get<unknown>("/api/workspaces").pipe(map((body) => WorkspaceListResponse.parse(body)));
  }

  createWorkspace(name: string): Observable<WorkspaceSummary> {
    return this.http.post<unknown>("/api/workspaces", { name }).pipe(map((body) => WorkspaceSummary.parse(body)));
  }

  getWorkspace(workspaceId: string): Observable<WorkspaceDetail> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}`).pipe(map((body) => WorkspaceDetail.parse(body)));
  }

  changeMemberRole(workspaceId: string, userId: string, role: WorkspaceRole): Observable<WorkspaceMember> {
    return this.http
      .patch<unknown>(`/api/workspaces/${workspaceId}/members/${userId}`, { role })
      .pipe(map((body) => WorkspaceMember.parse(body)));
  }

  /** `DELETE` sendet einen leeren JSON-Body, weil der Server für verändernde Anfragen `application/json` verlangt. */
  removeMember(workspaceId: string, userId: string): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/members/${userId}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  createInvitation(workspaceId: string, request: CreateInvitationRequestInput): Observable<CreateInvitationResponse> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/invitations`, request)
      .pipe(map((body) => CreateInvitationResponse.parse(body)));
  }

  listInvitations(workspaceId: string): Observable<InvitationListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/invitations`).pipe(map((body) => InvitationListResponse.parse(body)));
  }

  revokeInvitation(workspaceId: string, invitationId: string): Observable<Invitation> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/invitations/${invitationId}`, { body: {} })
      .pipe(map((body) => Invitation.parse(body)));
  }

  /** `GET /api/invitations/:token` (öffentlich). 404 bei unbekanntem, 410 bei abgelaufenem, widerrufenem oder aufgebrauchtem Link. */
  getInvitationPreview(token: string): Observable<InvitationPreview> {
    return this.http.get<unknown>(`/api/invitations/${encodeURIComponent(token)}`).pipe(map((body) => InvitationPreview.parse(body)));
  }

  /** Angemeldet beitreten. */
  joinInvitation(token: string): Observable<AcceptInvitationResponse> {
    return this.http
      .post<unknown>(`/api/invitations/${encodeURIComponent(token)}/accept`, {})
      .pipe(map((body) => AcceptInvitationResponse.parse(body)));
  }

  /** Ohne Anmeldung beitreten: legt das Konto an und meldet an. */
  registerViaInvitation(token: string, registration: InvitationRegistrationInput): Observable<AcceptInvitationResponse> {
    return this.http
      .post<unknown>(`/api/invitations/${encodeURIComponent(token)}/accept`, registration)
      .pipe(map((body) => AcceptInvitationResponse.parse(body)));
  }

  listProjects(workspaceId: string): Observable<ProjectListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/projects`).pipe(map((body) => ProjectListResponse.parse(body)));
  }

  createProject(workspaceId: string, request: CreateProjectRequestInput): Observable<Project> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects`, request).pipe(map((body) => Project.parse(body)));
  }

  getProject(workspaceId: string, projectId: string): Observable<ProjectDetail> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}`)
      .pipe(map((body) => ProjectDetail.parse(body)));
  }

  addRepository(workspaceId: string, projectId: string, request: AddRepositoryRequestInput): Observable<Repository> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/repositories`, request)
      .pipe(map((body) => Repository.parse(body)));
  }

  removeRepository(workspaceId: string, projectId: string, repositoryId: string): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/repositories/${repositoryId}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  /** FR-HOST-01: erzeugt einen einmaligen Join-Befehl; er wird nur in dieser Antwort ausgegeben. */
  createHostRegistrationToken(workspaceId: string): Observable<CreateRegistrationTokenResponse> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/hosts/registration-tokens`, {})
      .pipe(map((body) => CreateRegistrationTokenResponse.parse(body)));
  }

  listHosts(workspaceId: string): Observable<HostListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/hosts`).pipe(map((body) => HostListResponse.parse(body)));
  }

  updateHost(workspaceId: string, hostId: string, request: UpdateHostRequest): Observable<Host> {
    return this.http.patch<unknown>(`/api/workspaces/${workspaceId}/hosts/${hostId}`, request).pipe(map((body) => Host.parse(body)));
  }

  removeHost(workspaceId: string, hostId: string): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/hosts/${hostId}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  listRunners(workspaceId: string, projectId: string): Observable<RunnerListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/runners`)
      .pipe(map((body) => RunnerListResponse.parse(body)));
  }

  startRunner(workspaceId: string, projectId: string, hostId: string): Observable<Runner> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/runners`, { hostId })
      .pipe(map((body) => Runner.parse(body)));
  }

  updateRunnerPolicy(workspaceId: string, projectId: string, runnerId: string, policy: RunnerPolicy): Observable<Runner> {
    return this.http
      .patch<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}`, { policy })
      .pipe(map((body) => Runner.parse(body)));
  }

  stopRunner(workspaceId: string, projectId: string, runnerId: string): Observable<Runner> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/runners/${runnerId}/stop`, {})
      .pipe(map((body) => Runner.parse(body)));
  }
}
