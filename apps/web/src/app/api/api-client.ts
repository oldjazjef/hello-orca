import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import {
  type BoardOp,
  type DeleteProjectRequestInput,
  BoardChangesResponse,
  BoardOpsResponse,
  BoardResponse,
  AcceptInvitationResponse,
  ChangeSet,
  CoordinatorSettings,
  type EditPlanRequest,
  Plan,
  type ArchiveJobFlowRequest,
  type RetargetJobRequest,
  type UpdateCoordinatorSettingsRequest,
  type UpdateMergeSettingsRequestInput,
  MergeSettings,
  type AddRepositoryRequestInput,
  ChatMessage,
  ChatMessageListResponse,
  type CreateInvitationRequestInput,
  CreateInvitationResponse,
  CreateRegistrationTokenResponse,
  type CreateProjectRequestInput,
  HealthResponse,
  ServerStatus,
  Host,
  LoginFlow,
  type LoginProvider,
  HostListResponse,
  type InstantiateTemplateRequest,
  Invitation,
  InvitationListResponse,
  InvitationPreview,
  type InvitationRegistrationInput,
  Job,
  JobDetail,
  JobListResponse,
  SidebarJobListResponse,
  JobOutputPage,
  type ListMessagesQuery,
  type LoginRequest,
  LogoutResponse,
  MentionCandidateListResponse,
  ThreadImageListResponse,
  type ChangePasswordRequest,
  OkResponse,
  type PostMessageRequestInput,
  type AnswerQuestionRequestInput,
  Project,
  ProjectDetail,
  ProjectFile,
  ProjectFileListResponse,
  ProjectListResponse,
  UPLOAD_HEADER,
  ProjectTeam,
  ProjectTeamListResponse,
  Repository,
  Runner,
  RunnerListResponse,
  type RunnerPolicy,
  type SetupRequestInput,
  SetupStatus,
  type TeamInputInput,
  TeamTemplate,
  TeamTemplateListResponse,
  type UpdateHostRequest,
  UserProfile,
  WorkspaceDetail,
  WorkspaceListResponse,
  WorkspaceMember,
  type WorkspaceRole,
  WorkspaceSummary,
  HarnessResponse,
  type HarnessPluginId,
  type UpdateHarnessPluginRequest,
} from "@orca/protocol";
import { ChatActivityResponse, type CreateChatRequestInput, ProjectChat, ProjectChatListResponse, type UpdateChatRequest } from "@orca/protocol";
import { map, type Observable } from "rxjs";

/**
 * Typisierter Zugriff auf die hello-orca-API. Antworten werden zur Laufzeit mit den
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

  /** `GET /api/admin/status`: nur für Instanz-Admins (sonst 403). */
  getServerStatus(): Observable<ServerStatus> {
    return this.http.get<unknown>("/api/admin/status").pipe(map((body) => ServerStatus.parse(body)));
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

  changePassword(request: ChangePasswordRequest): Observable<OkResponse> {
    return this.http.post<unknown>("/api/auth/password", request).pipe(map((body) => OkResponse.parse(body)));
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

  /** Löscht das Projekt endgültig (nur Owner und Admins); `confirmName` muss dem Projektnamen entsprechen. */
  deleteProject(workspaceId: string, projectId: string, request: DeleteProjectRequestInput): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}`, { body: request })
      .pipe(map((body) => OkResponse.parse(body)));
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

  // ---------------------------------------------------------------- Ablage des Projekts

  /** Pfad der Ablage eines Projekts (auch für Download-Links). */
  filesPath(workspaceId: string, projectId: string): string {
    return `/api/workspaces/${workspaceId}/projects/${projectId}/files`;
  }

  listFiles(workspaceId: string, projectId: string): Observable<ProjectFileListResponse> {
    return this.http.get<unknown>(this.filesPath(workspaceId, projectId)).pipe(map((body) => ProjectFileListResponse.parse(body)));
  }

  /** Lädt eine Datei hoch (Bytes als Body); ein bestehender Pfad wird ersetzt. */
  uploadFile(workspaceId: string, projectId: string, path: string, content: Blob): Observable<ProjectFile> {
    return this.http
      .put<unknown>(`${this.filesPath(workspaceId, projectId)}/content`, content, {
        params: { path },
        headers: { "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      })
      .pipe(map((body) => ProjectFile.parse(body)));
  }

  /** Upload aus dem Chat: Der Server legt die Datei unter `chat/…` in der Ablage ab und vergibt den Pfad. */
  uploadChatFile(workspaceId: string, projectId: string, name: string, content: Blob): Observable<ProjectFile> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chat-uploads`, content, {
        params: { name },
        headers: { "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      })
      .pipe(map((body) => ProjectFile.parse(body)));
  }

  removeFile(workspaceId: string, projectId: string, fileId: string): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`${this.filesPath(workspaceId, projectId)}/${fileId}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Board des Projekts

  private boardPath(workspaceId: string, projectId: string): string {
    return `/api/workspaces/${workspaceId}/projects/${projectId}/board`;
  }

  getBoard(workspaceId: string, projectId: string): Observable<BoardResponse> {
    return this.http.get<unknown>(this.boardPath(workspaceId, projectId)).pipe(map((body) => BoardResponse.parse(body)));
  }

  boardChanges(workspaceId: string, projectId: string, since: number): Observable<BoardChangesResponse> {
    return this.http
      .get<unknown>(`${this.boardPath(workspaceId, projectId)}/changes`, { params: { since } })
      .pipe(map((body) => BoardChangesResponse.parse(body)));
  }

  applyBoardOps(workspaceId: string, projectId: string, ops: readonly BoardOp[]): Observable<BoardOpsResponse> {
    return this.http.post<unknown>(`${this.boardPath(workspaceId, projectId)}/ops`, { ops }).pipe(map((body) => BoardOpsResponse.parse(body)));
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

  /** Anmeldung einer CLI auf dem Host starten (nur Besitzer des Hosts). */
  startLogin(workspaceId: string, hostId: string, provider: LoginProvider): Observable<LoginFlow> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/hosts/${hostId}/logins`, { provider }).pipe(map((body) => LoginFlow.parse(body)));
  }

  loginFlow(workspaceId: string, hostId: string, flowId: string): Observable<LoginFlow> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/hosts/${hostId}/logins/${flowId}`).pipe(map((body) => LoginFlow.parse(body)));
  }

  submitLoginCode(workspaceId: string, hostId: string, flowId: string, code: string): Observable<LoginFlow> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/hosts/${hostId}/logins/${flowId}/code`, { code })
      .pipe(map((body) => LoginFlow.parse(body)));
  }

  cancelLogin(workspaceId: string, hostId: string, flowId: string): Observable<LoginFlow> {
    return this.http.delete<unknown>(`/api/workspaces/${workspaceId}/hosts/${hostId}/logins/${flowId}`).pipe(map((body) => LoginFlow.parse(body)));
  }

  recheckLogins(workspaceId: string, hostId: string): Observable<OkResponse> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/hosts/${hostId}/logins/recheck`, {}).pipe(map((body) => OkResponse.parse(body)));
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
  // ---------------------------------------------------------------- Team-Vorlagen (FR-TEAM-01/02)

  listTeamTemplates(workspaceId: string): Observable<TeamTemplateListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/team-templates`)
      .pipe(map((body) => TeamTemplateListResponse.parse(body)));
  }

  createTeamTemplate(workspaceId: string, team: TeamInputInput): Observable<TeamTemplate> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/team-templates`, team)
      .pipe(map((body) => TeamTemplate.parse(body)));
  }

  updateTeamTemplate(workspaceId: string, templateId: string, team: TeamInputInput): Observable<TeamTemplate> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/team-templates/${templateId}`, team)
      .pipe(map((body) => TeamTemplate.parse(body)));
  }

  deleteTeamTemplate(workspaceId: string, templateId: string): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/team-templates/${templateId}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Teams im Projekt (FR-TEAM-03/04)

  listProjectTeams(workspaceId: string, projectId: string): Observable<ProjectTeamListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/teams`)
      .pipe(map((body) => ProjectTeamListResponse.parse(body)));
  }

  /** Kopiert eine Vorlage ins Projekt (FR-TEAM-03). */
  instantiateTeamTemplate(workspaceId: string, projectId: string, request: InstantiateTemplateRequest): Observable<ProjectTeam> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/teams`, request)
      .pipe(map((body) => ProjectTeam.parse(body)));
  }

  /** Passt ein Projekt-Team inkl. Agents an (projektspezifisch, FR-TEAM-03). */
  updateProjectTeam(workspaceId: string, projectId: string, teamId: string, team: TeamInputInput): Observable<ProjectTeam> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/teams/${teamId}`, team)
      .pipe(map((body) => ProjectTeam.parse(body)));
  }

  deleteProjectTeam(workspaceId: string, projectId: string, teamId: string): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/teams/${teamId}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Chat (FR-CHAT-01..04)

  /** Nachrichten des Hauptkanals (ohne `threadId`) oder eines Job-Threads. `before` ist der `nextCursor` der vorigen Antwort. */
  listMessages(workspaceId: string, projectId: string, query: Partial<ListMessagesQuery> = {}): Observable<ChatMessageListResponse> {
    const params: Record<string, string> = {};
    if (query.threadId !== undefined) {
      params["threadId"] = query.threadId;
    }
    if (query.chatId !== undefined) {
      params["chatId"] = query.chatId;
    }
    if (query.before !== undefined) {
      params["before"] = query.before;
    }
    if (query.limit !== undefined) {
      params["limit"] = String(query.limit);
    }
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/messages`, { params })
      .pipe(map((body) => ChatMessageListResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Eigene Chats

  /** Eigene Chats des Projekts neben dem Hauptchat, zuletzt aktive zuerst; mit `archived` nur die archivierten. */
  listChats(workspaceId: string, projectId: string, archived = false): Observable<ProjectChatListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chats`, { params: { archived: String(archived) } })
      .pipe(map((body) => ProjectChatListResponse.parse(body)));
  }

  /** Neuer Chat oder Fork ab einer Nachricht. */
  createChat(workspaceId: string, projectId: string, request: CreateChatRequestInput): Observable<ProjectChat> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chats`, request).pipe(map((body) => ProjectChat.parse(body)));
  }

  deleteChat(workspaceId: string, projectId: string, chatId: string): Observable<void> {
    return this.http.delete<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chats/${chatId}`).pipe(map(() => undefined));
  }

  /** Status je Projekt und Chat (gearbeitet wird / ein Mensch ist gefragt) für die Seitenleiste. */
  getChatActivity(workspaceId: string): Observable<ChatActivityResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/chat-activity`).pipe(map((body) => ChatActivityResponse.parse(body)));
  }

  updateChat(workspaceId: string, projectId: string, chatId: string, request: UpdateChatRequest): Observable<ProjectChat> {
    return this.http.patch<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chats/${chatId}`, request).pipe(map((body) => ProjectChat.parse(body)));
  }

  postMessage(workspaceId: string, projectId: string, request: PostMessageRequestInput): Observable<ChatMessage> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/messages`, request)
      .pipe(map((body) => ChatMessage.parse(body)));
  }

  /** Frage eines Agents beantworten: Option und/oder Text; gilt im Hauptchat und im Thread. */
  answerQuestion(workspaceId: string, projectId: string, questionId: string, request: AnswerQuestionRequestInput): Observable<ChatMessage> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/questions/${questionId}/answer`, request)
      .pipe(map((body) => ChatMessage.parse(body)));
  }

  /** Vorschläge für @mentions: Mitglieder, Teams und Agents des Projekts (FR-TEAM-05). */
  /** Bilder aus den Job-Threads des Projekts (ohne Bytes), für die Vorschau an den Job-Karten. */
  listThreadImages(workspaceId: string, projectId: string): Observable<ThreadImageListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/thread-images`)
      .pipe(map((body) => ThreadImageListResponse.parse(body)));
  }

  listMentionCandidates(workspaceId: string, projectId: string): Observable<MentionCandidateListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/mention-candidates`)
      .pipe(map((body) => MentionCandidateListResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Jobs (FR-JOB-01..11)

  listJobs(workspaceId: string, projectId: string): Observable<JobListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs`)
      .pipe(map((body) => JobListResponse.parse(body)));
  }

  /** Jobs aller Projekte des Workspaces für die Seitenleiste «Läufe» (offen, kürzlich beendet, offene Change Sets). */
  listSidebarJobs(workspaceId: string): Observable<SidebarJobListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/sidebar-jobs`).pipe(map((body) => SidebarJobListResponse.parse(body)));
  }

  /** Detail mit Change Set (FR-MERGE-02) und Länge der Zusammenfassung. */
  getJob(workspaceId: string, projectId: string, jobId: string): Observable<JobDetail> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}`)
      .pipe(map((body) => JobDetail.parse(body)));
  }

  /** Ausgabe ab `afterSeq` (FR-JOB-06); `nextAfterSeq` ist der Cursor der nächsten Seite. */
  jobOutput(workspaceId: string, projectId: string, jobId: string, query: { readonly afterSeq?: number; readonly limit?: number } = {}): Observable<JobOutputPage> {
    const params: Record<string, string> = {};
    if (query.afterSeq !== undefined) {
      params["afterSeq"] = String(query.afterSeq);
    }
    if (query.limit !== undefined) {
      params["limit"] = String(query.limit);
    }
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/output`, { params })
      .pipe(map((body) => JobOutputPage.parse(body)));
  }

  /** Erneuter Versuch (FR-JOB-10); liefert den neuen Job. */
  retryJob(workspaceId: string, projectId: string, jobId: string): Observable<Job> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/retry`, {})
      .pipe(map((body) => Job.parse(body)));
  }

  /** Abbrechen (FR-JOB-08). Berechtigungen prüft der Server; 403 kommt mit deutscher Meldung. */
  cancelJob(workspaceId: string, projectId: string, jobId: string): Observable<Job> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/cancel`, {})
      .pipe(map((body) => Job.parse(body)));
  }

  /** Freigeben und mergen (FR-MERGE-03); der Server prüft die Berechtigung. */
  approveChangeSet(workspaceId: string, projectId: string, jobId: string): Observable<ChangeSet> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/change-set/approve-and-merge`, {})
      .pipe(map((body) => ChangeSet.parse(body)));
  }

  /** Stand der PRs neu abfragen (FR-CHAT-06). */
  refreshChangeSet(workspaceId: string, projectId: string, jobId: string): Observable<ChangeSet> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/change-set/refresh`, {})
      .pipe(map((body) => ChangeSet.parse(body)));
  }

  /** Konfliktjob anstossen (FR-MERGE-05); liefert den neuen Job. */
  startConflictJob(workspaceId: string, projectId: string, jobId: string): Observable<Job> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/change-set/conflict-job`, {})
      .pipe(map((body) => Job.parse(body)));
  }

  /** Ein Plan des Koordinators mit dem Stand seiner Teilaufgaben (FR-KOOR-03/05). */
  getPlan(workspaceId: string, projectId: string, planId: string): Observable<Plan> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/plans/${planId}`).pipe(map((body) => Plan.parse(body)));
  }

  /** Freigabe eines Plans (FR-KOOR-03); der Server legt die Jobs mit ihren Abhängigkeiten an. */
  approvePlan(workspaceId: string, projectId: string, planId: string): Observable<Plan> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/plans/${planId}/approve`, {}).pipe(map((body) => Plan.parse(body)));
  }

  /** Ablehnen eines Plans; er wird nicht ausgeführt. */
  rejectPlan(workspaceId: string, projectId: string, planId: string): Observable<Plan> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/plans/${planId}/reject`, {}).pipe(map((body) => Plan.parse(body)));
  }

  /** Bearbeiten eines Plans vor der Freigabe (FR-KOOR-04): die verbleibenden Teilaufgaben komplett. */
  editPlan(workspaceId: string, projectId: string, planId: string, request: EditPlanRequest): Observable<Plan> {
    return this.http.put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/plans/${planId}/tasks`, request).pipe(map((body) => Plan.parse(body)));
  }

  getCoordinatorSettings(workspaceId: string, projectId: string): Observable<CoordinatorSettings> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/coordinator`).pipe(map((body) => CoordinatorSettings.parse(body)));
  }

  updateCoordinatorSettings(workspaceId: string, projectId: string, request: UpdateCoordinatorSettingsRequest): Observable<CoordinatorSettings> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/coordinator`, request)
      .pipe(map((body) => CoordinatorSettings.parse(body)));
  }

  /** Einem anderen Team bzw. Agent zuweisen (FR-KOOR-04); nur wartende Jobs. */
  /** Ablauf im Reiter «Jobs» archivieren oder zurückholen (nur Darstellung); liefert die geänderten Jobs. */
  archiveJobFlow(workspaceId: string, projectId: string, request: ArchiveJobFlowRequest): Observable<JobListResponse> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/archive-flow`, request)
      .pipe(map((body) => JobListResponse.parse(body)));
  }

  retargetJob(workspaceId: string, projectId: string, jobId: string, request: RetargetJobRequest): Observable<Job> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/retarget`, request).pipe(map((body) => Job.parse(body)));
  }

  getMergeSettings(workspaceId: string, projectId: string): Observable<MergeSettings> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/merge-settings`)
      .pipe(map((body) => MergeSettings.parse(body)));
  }

  getHarness(workspaceId: string, projectId: string): Observable<HarnessResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/harness`).pipe(map((body) => HarnessResponse.parse(body)));
  }

  /** Ändert ein Plugin des Harness (Schalter und/oder Konfiguration). */
  updateHarnessPlugin(workspaceId: string, projectId: string, id: HarnessPluginId, request: UpdateHarnessPluginRequest): Observable<HarnessResponse> {
    return this.http.put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/harness/${id}`, request).pipe(map((body) => HarnessResponse.parse(body)));
  }

  updateMergeSettings(workspaceId: string, projectId: string, settings: UpdateMergeSettingsRequestInput): Observable<MergeSettings> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/merge-settings`, settings)
      .pipe(map((body) => MergeSettings.parse(body)));
  }
}
