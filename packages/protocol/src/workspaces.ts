import { z } from "zod";
import { DisplayName, Email, Password, UserProfile, WorkspaceRole } from "./auth.js";
import { HarnessPluginId } from "./harness.js";

/** General confirmation without payload (e.g. after deleting). */
export const OkResponse = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponse>;

/** Timestamp as an ISO-8601 string (UTC), as `Date#toISOString` returns it. */
export const IsoTimestamp = z.iso.datetime();

/** Handle of a team, agent or user for @mentions (FR-TEAM-05): lowercase letters, digits, hyphen. */
export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Name of a workspace, project etc.: not empty, at most 100 characters. */
const entityName = (label: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Please enter ${label}.` })
    .max(100, { error: "At most 100 characters allowed." });

// ---------------------------------------------------------------- Workspaces (FR-WS-01, 04, 05)

export const WorkspaceName = entityName("a workspace name");

/** Body of `POST /api/workspaces`. */
export const CreateWorkspaceRequest = z.object({ name: WorkspaceName });
export type CreateWorkspaceRequest = z.infer<typeof CreateWorkspaceRequest>;

export const WorkspaceMember = z.object({
  userId: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  /** Handle for @mentions (unique per instance, derived from the display name). */
  handle: z.string(),
  role: WorkspaceRole,
});
export type WorkspaceMember = z.infer<typeof WorkspaceMember>;

/** Response of `GET /api/workspaces/:id`: the workspace with the user's own role and all members. */
export const WorkspaceDetail = z.object({
  id: z.uuid(),
  name: z.string(),
  role: WorkspaceRole,
  members: z.array(WorkspaceMember),
});
export type WorkspaceDetail = z.infer<typeof WorkspaceDetail>;

/** Body of `PATCH /api/workspaces/:id/members/:userId`. */
export const UpdateMemberRoleRequest = z.object({ role: WorkspaceRole });
export type UpdateMemberRoleRequest = z.infer<typeof UpdateMemberRoleRequest>;

// ---------------------------------------------------------------- Invitations (FR-SRV-07, FR-WS-02/03)

/** Role an invitation grants; owners are not invited by link. */
export const InvitationRole = z.enum(["member", "admin"]);
export type InvitationRole = z.infer<typeof InvitationRole>;

export const INVITATION_DEFAULT_EXPIRY_DAYS = 7;

/** Body of `POST /api/workspaces/:id/invitations`; all fields have defaults (member, 7 days, 1 use). */
export const CreateInvitationRequest = z.object({
  role: InvitationRole.default("member"),
  expiresInDays: z.number().int().min(1).max(90).default(INVITATION_DEFAULT_EXPIRY_DAYS),
  maxUses: z.number().int().min(1).max(1000).default(1),
});
export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequest>;
export type CreateInvitationRequestInput = z.input<typeof CreateInvitationRequest>;

export const InvitationStatus = z.enum(["active", "expired", "revoked", "exhausted"]);
export type InvitationStatus = z.infer<typeof InvitationStatus>;

export const Invitation = z.object({
  id: z.uuid(),
  role: InvitationRole,
  /** Display name of the creator; `null` if the account no longer exists. */
  createdByName: z.string().nullable(),
  createdAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
  maxUses: z.number().int(),
  useCount: z.number().int(),
  revokedAt: IsoTimestamp.nullable(),
  status: InvitationStatus,
});
export type Invitation = z.infer<typeof Invitation>;

/** Response of `POST /api/workspaces/:id/invitations`: the full link is output only here, once. */
export const CreateInvitationResponse = z.object({ invitation: Invitation, link: z.string() });
export type CreateInvitationResponse = z.infer<typeof CreateInvitationResponse>;

export const InvitationListResponse = z.object({ invitations: z.array(Invitation) });
export type InvitationListResponse = z.infer<typeof InvitationListResponse>;

/** Response of `GET /api/invitations/:token` (public). */
export const InvitationPreview = z.object({
  instanceName: z.string(),
  workspaceName: z.string(),
  /** `true` if the request has no valid session and joining requires a new account. */
  requiresRegistration: z.boolean(),
});
export type InvitationPreview = z.infer<typeof InvitationPreview>;

/** Account details with which an invitation is accepted without signing in (the only registration path). */
export const InvitationRegistration = z.object({ email: Email, displayName: DisplayName, password: Password });
export type InvitationRegistration = z.infer<typeof InvitationRegistration>;
export type InvitationRegistrationInput = z.input<typeof InvitationRegistration>;

/** Body of `POST /api/invitations/:token/accept` for signed-in users: empty. */
export const AcceptInvitationJoinRequest = z.object({});
export type AcceptInvitationJoinRequest = z.infer<typeof AcceptInvitationJoinRequest>;

/** Response of `POST /api/invitations/:token/accept`. */
export const AcceptInvitationResponse = z.object({
  user: UserProfile,
  workspaceId: z.uuid(),
  workspaceName: z.string(),
});
export type AcceptInvitationResponse = z.infer<typeof AcceptInvitationResponse>;

// ---------------------------------------------------------------- Projects (FR-PRJ-01/02)

export const ProjectName = entityName("a project name");

export const CreateProjectRequest = z.object({
  name: ProjectName,
  description: z
    .string()
    .trim()
    .max(2000, { error: "At most 2000 characters allowed." })
    .default(""),
});
export type CreateProjectRequest = z.infer<typeof CreateProjectRequest>;
export type CreateProjectRequestInput = z.input<typeof CreateProjectRequest>;

/** Body of `PATCH /api/workspaces/:id/projects/:projectId`: name and description. Owners and admins only. */
export const UpdateProjectRequest = z.object({ name: ProjectName, description: CreateProjectRequest.shape.description });
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequest>;
export type UpdateProjectRequestInput = z.input<typeof UpdateProjectRequest>;

/**
 * Body of `DELETE /api/workspaces/:id/projects/:projectId`: for safety the project name must be sent exactly
 * as it is called (spaces at the edges do not count). Owners and admins only.
 */
export const DeleteProjectRequest = z.object({ confirmName: z.string().trim().min(1, { error: "Please type the project name." }).max(200) });
export type DeleteProjectRequest = z.infer<typeof DeleteProjectRequest>;
export type DeleteProjectRequestInput = z.input<typeof DeleteProjectRequest>;

export const Project = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  name: z.string(),
  description: z.string(),
  createdAt: IsoTimestamp,
  archivedAt: IsoTimestamp.nullable(),
  /**
   * Remote work (work from the mobile app) is allowed. If `false`, the server rejects every write request of an
   * `app` session for this project (messages, jobs, approvals, answers, settings); the app shows the project read-only.
   */
  remoteWorkAllowed: z.boolean(),
});
export type Project = z.infer<typeof Project>;

/** Body of `PUT /api/workspaces/:id/projects/:projectId/remote-work`. Owners and admins only. */
export const UpdateRemoteWorkRequest = z.object({ allowed: z.boolean() });
export type UpdateRemoteWorkRequest = z.infer<typeof UpdateRemoteWorkRequest>;

/** Error code (`code` in the 403 body) when an app session writes to a project with remote work turned off. */
export const REMOTE_WORK_DISABLED_CODE = "remote_work_disabled";

export const ProjectListResponse = z.object({ projects: z.array(Project) });
export type ProjectListResponse = z.infer<typeof ProjectListResponse>;

// ---------------------------------------------------------------- Repositories (FR-REPO-01/02)

/** Alias of a repository; serves as the folder name in the runner (FR-REPO-02). */
export const REPOSITORY_ALIAS_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const RepositoryAlias = z.string().trim().regex(REPOSITORY_ALIAS_PATTERN, {
  error: "Lowercase letters, digits and hyphens only, at most 63 characters, must not start with a hyphen.",
});

/** `git@host:path/repo.git` (SCP notation), without password and without whitespace. */
const SCP_GIT_URL = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$/;

/**
 * Checks whether `value` is a permissible Git URL: `https://host/path`, `ssh://[user@]host[:port]/path` or
 * `git@host:path`. Credentials in the URL (`user:password@`, token) are forbidden; no secrets are stored.
 */
export function isValidGitUrl(value: string): boolean {
  if (/\s/.test(value) || value.length > 500) {
    return false;
  }
  if (SCP_GIT_URL.test(value)) {
    return !value.startsWith("-");
  }
  if (!URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  if (url.password !== "" || url.hostname === "" || url.pathname.length <= 1 || url.search !== "" || url.hash !== "") {
    return false;
  }
  if (url.protocol === "https:") {
    return url.username === "";
  }
  return url.protocol === "ssh:";
}

export const GitUrl = z
  .string()
  .trim()
  .refine(isValidGitUrl, { error: "Please enter an https:// or ssh address (e.g. git@github.com:company/repo.git) without credentials." });

export const DefaultBranch = z
  .string()
  .trim()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, { error: "Invalid branch name." })
  .refine((value) => !value.includes("..") && !value.includes("//") && !value.endsWith("/") && !value.endsWith(".lock"), {
    error: "Invalid branch name.",
  });

/** Body of `POST /api/workspaces/:id/projects/:projectId/repositories`. */
export const AddRepositoryRequest = z.object({
  url: GitUrl,
  alias: RepositoryAlias,
  defaultBranch: DefaultBranch.default("main"),
});
export type AddRepositoryRequest = z.infer<typeof AddRepositoryRequest>;
export type AddRepositoryRequestInput = z.input<typeof AddRepositoryRequest>;

export const Repository = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  url: z.string(),
  defaultBranch: z.string(),
  alias: z.string(),
  createdAt: IsoTimestamp,
});
export type Repository = z.infer<typeof Repository>;

export const RepositoryListResponse = z.object({ repositories: z.array(Repository) });
export type RepositoryListResponse = z.infer<typeof RepositoryListResponse>;

/** Response of `GET /api/workspaces/:id/projects/:projectId`. */
export const ProjectDetail = Project.extend({
  repositories: z.array(Repository),
  /** The project's enabled harness plugins (e.g. `scratchpad` for the "Files" tab). */
  plugins: z.array(HarnessPluginId),
});
export type ProjectDetail = z.infer<typeof ProjectDetail>;

// ---------------------------------------------------------------- Audit-Log (FR-AUD-03)

export const AuditAction = z.enum([
  "invitation.created",
  "invitation.revoked",
  "invitation.accepted",
  "member.role_changed",
  "member.removed",
  "host.enrolled",
  "host.revoked",
  "runner.policy_changed",
  "team_template.created",
  "team_template.updated",
  "team_template.deleted",
  "model_provider.created",
  "model_provider.updated",
  "model_provider.deleted",
  "job.cancelled",
  "change_set.approved",
  "change_set.merged",
  "change_set.merge_failed",
  "job.retargeted",
  "plan.approved",
  "plan.rejected",
  "plan.edited",
  "coordinator.settings_changed",
  "project.deleted",
  "harness.changed",
  "project.remote_work_changed",
  "schedule.changed",
]);
export type AuditAction = z.infer<typeof AuditAction>;

/** Objects affected by an action, e.g. `{ userId, from, to }`; only flat values. */
export const AuditTarget = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export type AuditTarget = z.infer<typeof AuditTarget>;

export const AuditEntry = z.object({
  id: z.uuid(),
  action: AuditAction,
  actor: z.object({ id: z.uuid(), displayName: z.string() }).nullable(),
  target: AuditTarget,
  createdAt: IsoTimestamp,
});
export type AuditEntry = z.infer<typeof AuditEntry>;

export const AuditListResponse = z.object({ entries: z.array(AuditEntry) });
export type AuditListResponse = z.infer<typeof AuditListResponse>;
