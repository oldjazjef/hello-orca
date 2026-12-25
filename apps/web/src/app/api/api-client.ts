import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import {
  type ChainDecisionRequest,
  Schedule,
  type ScheduleInputFields,
  ScheduleListResponse,
  ScheduleSettings,
  SidebarScheduleListResponse,
  ModelProvider,
  type ModelProviderInputInput,
  ModelProviderListResponse,
  type BoardOp,
  type DeleteProjectRequestInput,
  type UpdateProjectRequestInput,
  type UpdateRemoteWorkRequest,
  BoardChangesResponse,
  BoardListResponse,
  BoardOpsResponse,
  BoardResponse,
  BoardSummary,
  type CreateBoardRequest,
  type RenameBoardRequest,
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
  ServerUpdateStatus,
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
  ContextMentionCandidateListResponse,
  ThreadImageListResponse,
  type ChangePasswordRequest,
  OkResponse,
  type PostMessageRequestInput,
  type AnswerQuestionRequestInput,
  Project,
  ProjectDetail,
  ProjectFile,
  type MoveFilesRequest,
  MoveFilesResponse,
  ProjectFileListResponse,
  ProjectReference,
  ProjectReferenceListResponse,
  type ReferenceSheetInput,
  type ReviewAnswerRequestInput,
  type ReferenceSlug,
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
import { ChatActivityResponse, type FilesArchiveRequest, FilesQuota, type UpdateFilesQuotaRequest, type CreateChatRequestInput, ProjectChat, ProjectChatListResponse, type UpdateChatRequest } from "@orca/protocol";
import { map, type Observable } from "rxjs";

/**
 * Typed access to the hello-orca API. Responses are validated at runtime with the
 * Zod schemas from `@orca/protocol`; invalid responses lead to an error.
 * Mutating requests always send a JSON body (the server requires `application/json`).
 */
@Injectable({ providedIn: "root" })
export class ApiClient {
  private readonly http = inject(HttpClient);

  /** `GET /api/health`. HTTP errors (e.g. 503) or an invalid body produce an error. */
  getHealth(): Observable<HealthResponse> {
    return this.http.get<unknown>("/api/health").pipe(map((body) => HealthResponse.parse(body)));
  }

  /** `GET /api/admin/status`: instance admins only (otherwise 403). */
  getServerStatus(): Observable<ServerStatus> {
    return this.http.get<unknown>("/api/admin/status").pipe(map((body) => ServerStatus.parse(body)));
  }

  /** `GET /api/admin/update`: update notice (instance admins only). */
  getServerUpdate(): Observable<ServerUpdateStatus> {
    return this.http.get<unknown>("/api/admin/update").pipe(map((body) => ServerUpdateStatus.parse(body)));
  }

  /** `POST /api/admin/update/check`: checks for a new release right away. */
  checkServerUpdate(): Observable<ServerUpdateStatus> {
    return this.http.post<unknown>("/api/admin/update/check", {}).pipe(map((body) => ServerUpdateStatus.parse(body)));
  }

  getSetupStatus(): Observable<SetupStatus> {
    return this.http.get<unknown>("/api/setup/status").pipe(map((body) => SetupStatus.parse(body)));
  }

  /** `POST /api/setup`: completes the setup and signs in the new admin. */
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

  /** `DELETE` sends an empty JSON body because the server requires `application/json` for mutating requests. */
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

  /** `GET /api/invitations/:token` (public). 404 for an unknown link, 410 for an expired, revoked or used-up link. */
  getInvitationPreview(token: string): Observable<InvitationPreview> {
    return this.http.get<unknown>(`/api/invitations/${encodeURIComponent(token)}`).pipe(map((body) => InvitationPreview.parse(body)));
  }

  /** Join while signed in. */
  joinInvitation(token: string): Observable<AcceptInvitationResponse> {
    return this.http
      .post<unknown>(`/api/invitations/${encodeURIComponent(token)}/accept`, {})
      .pipe(map((body) => AcceptInvitationResponse.parse(body)));
  }

  /** Join without being signed in: creates the account and signs in. */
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

  /** Changes name and description of the project (owners and admins only). */
  updateProject(workspaceId: string, projectId: string, request: UpdateProjectRequestInput): Observable<Project> {
    return this.http.patch<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}`, request).pipe(map((body) => Project.parse(body)));
  }

  /** Allows or forbids remote work (writes from the mobile app) for the project (owners and admins only). */
  setRemoteWork(workspaceId: string, projectId: string, request: UpdateRemoteWorkRequest): Observable<Project> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/remote-work`, request)
      .pipe(map((body) => Project.parse(body)));
  }

  /** Deletes the project permanently (owners and admins only); `confirmName` must match the project name. */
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

  // ---------------------------------------------------------------- Project files

  /** Path of a project's files (also for download links). */
  filesPath(workspaceId: string, projectId: string): string {
    return `/api/workspaces/${workspaceId}/projects/${projectId}/files`;
  }

  listFiles(workspaceId: string, projectId: string): Observable<ProjectFileListResponse> {
    return this.http.get<unknown>(this.filesPath(workspaceId, projectId)).pipe(map((body) => ProjectFileListResponse.parse(body)));
  }

  /** Uploads a file (bytes as body); an existing path is replaced. */
  uploadFile(workspaceId: string, projectId: string, path: string, content: Blob): Observable<ProjectFile> {
    return this.http
      .put<unknown>(`${this.filesPath(workspaceId, projectId)}/content`, content, {
        params: { path },
        headers: { "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      })
      .pipe(map((body) => ProjectFile.parse(body)));
  }

  /** Upload from the chat: the server stores the file under `chat/…` in the files and assigns the path. */
  uploadChatFile(workspaceId: string, projectId: string, name: string, content: Blob): Observable<ProjectFile> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chat-uploads`, content, {
        params: { name },
        headers: { "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
      })
      .pipe(map((body) => ProjectFile.parse(body)));
  }

  /** Space limit of the project's Files and its use. */
  getFilesQuota(workspaceId: string, projectId: string): Observable<FilesQuota> {
    return this.http.get<unknown>(`${this.filesPath(workspaceId, projectId)}/quota`).pipe(map((body) => FilesQuota.parse(body)));
  }

  /** Sets the limit (`null` = instance default); owners and admins only. */
  setFilesQuota(workspaceId: string, projectId: string, request: UpdateFilesQuotaRequest): Observable<FilesQuota> {
    return this.http.put<unknown>(`${this.filesPath(workspaceId, projectId)}/quota`, request).pipe(map((body) => FilesQuota.parse(body)));
  }

  /** ZIP of a selection (single files by ID, folders by path); the archive is built and streamed by the server. */
  downloadFilesArchive(workspaceId: string, projectId: string, request: FilesArchiveRequest): Observable<Blob> {
    return this.http.post(`${this.filesPath(workspaceId, projectId)}/archive`, request, { responseType: "blob" });
  }

  /** Renames or moves files and folders (all or none); references, boards and attachments follow. */
  moveFiles(workspaceId: string, projectId: string, request: MoveFilesRequest): Observable<MoveFilesResponse> {
    return this.http.post<unknown>(`${this.filesPath(workspaceId, projectId)}/move`, request).pipe(map((body) => MoveFilesResponse.parse(body)));
  }

  removeFile(workspaceId: string, projectId: string, fileId: string): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`${this.filesPath(workspaceId, projectId)}/${fileId}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Project references

  listReferences(workspaceId: string, projectId: string): Observable<ProjectReferenceListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/references`)
      .pipe(map((body) => ProjectReferenceListResponse.parse(body)));
  }

  /** Creates or replaces the sheet of a reference (`references/<slug>/reference.json`). */
  saveReference(workspaceId: string, projectId: string, slug: ReferenceSlug, sheet: ReferenceSheetInput): Observable<ProjectReference> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/references/${slug}`, sheet)
      .pipe(map((body) => ProjectReference.parse(body)));
  }

  /** Copies an image from Files into a reference (e.g. an approved review image). */
  addReferenceImage(workspaceId: string, projectId: string, slug: ReferenceSlug, fileId: string): Observable<ProjectReference> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/references/${slug}/images`, { fileId })
      .pipe(map((body) => ProjectReference.parse(body)));
  }

  /** Deletes a reference with its sheet and all images. */
  removeReference(workspaceId: string, projectId: string, slug: ReferenceSlug): Observable<OkResponse> {
    return this.http
      .delete<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/references/${slug}`, { body: {} })
      .pipe(map((body) => OkResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Project boards

  private boardsPath(workspaceId: string, projectId: string): string {
    return `/api/workspaces/${workspaceId}/projects/${projectId}/boards`;
  }

  /** The project's boards, oldest first (the server creates the first one if needed). */
  listBoards(workspaceId: string, projectId: string): Observable<BoardListResponse> {
    return this.http.get<unknown>(this.boardsPath(workspaceId, projectId)).pipe(map((body) => BoardListResponse.parse(body)));
  }

  createBoard(workspaceId: string, projectId: string, request: CreateBoardRequest): Observable<BoardSummary> {
    return this.http.post<unknown>(this.boardsPath(workspaceId, projectId), request).pipe(map((body) => BoardSummary.parse(body)));
  }

  renameBoard(workspaceId: string, projectId: string, boardId: string, request: RenameBoardRequest): Observable<BoardSummary> {
    return this.http.patch<unknown>(`${this.boardsPath(workspaceId, projectId)}/${boardId}`, request).pipe(map((body) => BoardSummary.parse(body)));
  }

  /** Deletes a board with its elements; images stay in Files. */
  deleteBoard(workspaceId: string, projectId: string, boardId: string): Observable<void> {
    return this.http.delete<unknown>(`${this.boardsPath(workspaceId, projectId)}/${boardId}`, { body: {} }).pipe(map(() => undefined));
  }

  getBoard(workspaceId: string, projectId: string, boardId: string): Observable<BoardResponse> {
    return this.http.get<unknown>(`${this.boardsPath(workspaceId, projectId)}/${boardId}`).pipe(map((body) => BoardResponse.parse(body)));
  }

  boardChanges(workspaceId: string, projectId: string, boardId: string, since: number): Observable<BoardChangesResponse> {
    return this.http
      .get<unknown>(`${this.boardsPath(workspaceId, projectId)}/${boardId}/changes`, { params: { since } })
      .pipe(map((body) => BoardChangesResponse.parse(body)));
  }

  applyBoardOps(workspaceId: string, projectId: string, boardId: string, ops: readonly BoardOp[]): Observable<BoardOpsResponse> {
    return this.http.post<unknown>(`${this.boardsPath(workspaceId, projectId)}/${boardId}/ops`, { ops }).pipe(map((body) => BoardOpsResponse.parse(body)));
  }

  /** FR-HOST-01: creates a one-time join command; it is only returned in this response. */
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

  /** Start the sign-in of a CLI on the host (host owner only). */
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
  // ---------------------------------------------------------------- Team templates (FR-TEAM-01/02)

  listModelProviders(workspaceId: string): Observable<ModelProviderListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/model-providers`).pipe(map((body) => ModelProviderListResponse.parse(body)));
  }

  createModelProvider(workspaceId: string, input: ModelProviderInputInput): Observable<ModelProvider> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/model-providers`, input).pipe(map((body) => ModelProvider.parse(body)));
  }

  updateModelProvider(workspaceId: string, providerId: string, input: ModelProviderInputInput): Observable<ModelProvider> {
    return this.http.put<unknown>(`/api/workspaces/${workspaceId}/model-providers/${providerId}`, input).pipe(map((body) => ModelProvider.parse(body)));
  }

  deleteModelProvider(workspaceId: string, providerId: string): Observable<OkResponse> {
    return this.http.delete<unknown>(`/api/workspaces/${workspaceId}/model-providers/${providerId}`, { body: {} }).pipe(map((body) => OkResponse.parse(body)));
  }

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

  // ---------------------------------------------------------------- Teams in the project (FR-TEAM-03/04)

  listProjectTeams(workspaceId: string, projectId: string): Observable<ProjectTeamListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/teams`)
      .pipe(map((body) => ProjectTeamListResponse.parse(body)));
  }

  /** Copies a template into the project (FR-TEAM-03). */
  instantiateTeamTemplate(workspaceId: string, projectId: string, request: InstantiateTemplateRequest): Observable<ProjectTeam> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/teams`, request)
      .pipe(map((body) => ProjectTeam.parse(body)));
  }

  /** Adjusts a project team incl. agents (project-specific, FR-TEAM-03). */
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

  /** Messages of the main channel (without `threadId`) or of a job thread. `before` is the `nextCursor` of the previous response. */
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

  // ---------------------------------------------------------------- Own chats

  /** The project's own chats besides the main chat, most recently active first; with `archived` only the archived ones. */
  listChats(workspaceId: string, projectId: string, archived = false): Observable<ProjectChatListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chats`, { params: { archived: String(archived) } })
      .pipe(map((body) => ProjectChatListResponse.parse(body)));
  }

  /** New chat or fork from a message. */
  createChat(workspaceId: string, projectId: string, request: CreateChatRequestInput): Observable<ProjectChat> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chats`, request).pipe(map((body) => ProjectChat.parse(body)));
  }

  deleteChat(workspaceId: string, projectId: string, chatId: string): Observable<void> {
    return this.http.delete<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/chats/${chatId}`).pipe(map(() => undefined));
  }

  /** Status per project and chat (work in progress / a human is asked) for the sidebar. */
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

  /** Answers an image review: one verdict per image and an optional overall comment. */
  answerReview(workspaceId: string, projectId: string, questionId: string, request: ReviewAnswerRequestInput): Observable<ChatMessage> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/questions/${questionId}/review`, request)
      .pipe(map((body) => ChatMessage.parse(body)));
  }

  /** Answer an agent's question: option and/or text; applies in the main chat and in the thread. */
  answerQuestion(workspaceId: string, projectId: string, questionId: string, request: AnswerQuestionRequestInput): Observable<ChatMessage> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/questions/${questionId}/answer`, request)
      .pipe(map((body) => ChatMessage.parse(body)));
  }

  /** Suggestions for @mentions: members, teams and agents of the project (FR-TEAM-05). */
  /** Images from the project's job threads (without bytes), for the preview on the job cards. */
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

  /** Suggestions for `@ref:`, `@board:`, `@file:`, `@job:`: references, boards, the last changed files and the newest jobs. */
  listContextMentionCandidates(workspaceId: string, projectId: string): Observable<ContextMentionCandidateListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/context-mention-candidates`, { params: { files: "true" } })
      .pipe(map((body) => ContextMentionCandidateListResponse.parse(body)));
  }

  // ---------------------------------------------------------------- Jobs (FR-JOB-01..11)

  listJobs(workspaceId: string, projectId: string): Observable<JobListResponse> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs`)
      .pipe(map((body) => JobListResponse.parse(body)));
  }

  /** Jobs of all projects of the workspace for the «Runs» sidebar (open, recently finished, open change sets). */
  listSidebarJobs(workspaceId: string): Observable<SidebarJobListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/sidebar-jobs`).pipe(map((body) => SidebarJobListResponse.parse(body)));
  }

  /** Detail with change set (FR-MERGE-02) and length of the summary. */
  getJob(workspaceId: string, projectId: string, jobId: string): Observable<JobDetail> {
    return this.http
      .get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}`)
      .pipe(map((body) => JobDetail.parse(body)));
  }

  /** Output from `afterSeq` (FR-JOB-06); `nextAfterSeq` is the cursor of the next page. */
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

  /** Retry (FR-JOB-10); returns the new job. */
  retryJob(workspaceId: string, projectId: string, jobId: string): Observable<Job> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/retry`, {})
      .pipe(map((body) => Job.parse(body)));
  }

  /** Loop protection: continue or stop the chain of a job held at its limit. */
  decideChain(workspaceId: string, projectId: string, jobId: string, action: ChainDecisionRequest["action"]): Observable<Job> {
    const body: ChainDecisionRequest = { action };
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/chain`, body)
      .pipe(map((response) => Job.parse(response)));
  }

  /** Cancel (FR-JOB-08). The server checks permissions; 403 comes with a message. */
  cancelJob(workspaceId: string, projectId: string, jobId: string): Observable<Job> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/cancel`, {})
      .pipe(map((body) => Job.parse(body)));
  }

  /** Approve and merge (FR-MERGE-03); the server checks the permission. */
  approveChangeSet(workspaceId: string, projectId: string, jobId: string): Observable<ChangeSet> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/change-set/approve-and-merge`, {})
      .pipe(map((body) => ChangeSet.parse(body)));
  }

  /** Re-query the state of the PRs (FR-CHAT-06). */
  refreshChangeSet(workspaceId: string, projectId: string, jobId: string): Observable<ChangeSet> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/change-set/refresh`, {})
      .pipe(map((body) => ChangeSet.parse(body)));
  }

  /** Trigger a conflict job (FR-MERGE-05); returns the new job. */
  startConflictJob(workspaceId: string, projectId: string, jobId: string): Observable<Job> {
    return this.http
      .post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/jobs/${jobId}/change-set/conflict-job`, {})
      .pipe(map((body) => Job.parse(body)));
  }

  /** A coordinator plan with the state of its subtasks (FR-KOOR-03/05). */
  getPlan(workspaceId: string, projectId: string, planId: string): Observable<Plan> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/plans/${planId}`).pipe(map((body) => Plan.parse(body)));
  }

  /** Approval of a plan (FR-KOOR-03); the server creates the jobs with their dependencies. */
  approvePlan(workspaceId: string, projectId: string, planId: string): Observable<Plan> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/plans/${planId}/approve`, {}).pipe(map((body) => Plan.parse(body)));
  }

  /** Rejecting a plan; it is not executed. */
  rejectPlan(workspaceId: string, projectId: string, planId: string): Observable<Plan> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/plans/${planId}/reject`, {}).pipe(map((body) => Plan.parse(body)));
  }

  /** Editing a plan before approval (FR-KOOR-04): the remaining subtasks in full. */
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

  /** Assign to another team or agent (FR-KOOR-04); waiting jobs only. */
  /** Archive or restore a flow in the «Jobs» tab (display only); returns the changed jobs. */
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

  /** Changes a harness plugin (switch and/or configuration). */
  updateHarnessPlugin(workspaceId: string, projectId: string, id: HarnessPluginId, request: UpdateHarnessPluginRequest): Observable<HarnessResponse> {
    return this.http.put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/harness/${id}`, request).pipe(map((body) => HarnessResponse.parse(body)));
  }

  updateMergeSettings(workspaceId: string, projectId: string, settings: UpdateMergeSettingsRequestInput): Observable<MergeSettings> {
    return this.http
      .put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/merge-settings`, settings)
      .pipe(map((body) => MergeSettings.parse(body)));
  }

  // ---------------------------------------------------------------- Schedules (recurring jobs)

  listSchedules(workspaceId: string, projectId: string): Observable<ScheduleListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/schedules`).pipe(map((body) => ScheduleListResponse.parse(body)));
  }

  createSchedule(workspaceId: string, projectId: string, input: ScheduleInputFields): Observable<Schedule> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/schedules`, input).pipe(map((body) => Schedule.parse(body)));
  }

  updateSchedule(workspaceId: string, projectId: string, scheduleId: string, input: ScheduleInputFields): Observable<Schedule> {
    return this.http.put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/schedules/${scheduleId}`, input).pipe(map((body) => Schedule.parse(body)));
  }

  deleteSchedule(workspaceId: string, projectId: string, scheduleId: string): Observable<void> {
    return this.http.delete<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/schedules/${scheduleId}`).pipe(map(() => undefined));
  }

  /** Starts a run of the schedule right away. */
  runSchedule(workspaceId: string, projectId: string, scheduleId: string): Observable<Schedule> {
    return this.http.post<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/schedules/${scheduleId}/run`, {}).pipe(map((body) => Schedule.parse(body)));
  }

  updateScheduleSettings(workspaceId: string, projectId: string, settings: ScheduleSettings): Observable<ScheduleSettings> {
    return this.http.put<unknown>(`/api/workspaces/${workspaceId}/projects/${projectId}/schedule-settings`, settings).pipe(map((body) => ScheduleSettings.parse(body)));
  }

  listSidebarSchedules(workspaceId: string): Observable<SidebarScheduleListResponse> {
    return this.http.get<unknown>(`/api/workspaces/${workspaceId}/sidebar-schedules`).pipe(map((body) => SidebarScheduleListResponse.parse(body)));
  }
}
