import { z } from "zod";
import { DisplayName, Email, Password, UserProfile, WorkspaceRole } from "./auth.js";
import { HarnessPluginId } from "./harness.js";

/** Allgemeine Bestätigung ohne Nutzdaten (z. B. nach dem Löschen). */
export const OkResponse = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof OkResponse>;

/** Zeitstempel als ISO-8601-String (UTC), wie ihn `Date#toISOString` liefert. */
export const IsoTimestamp = z.iso.datetime();

/** Handle eines Teams, Agents oder Benutzers für @mentions (FR-TEAM-05): Kleinbuchstaben, Ziffern, Bindestrich. */
export const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Name eines Workspaces, Projekts usw.: nicht leer, höchstens 100 Zeichen. */
const entityName = (label: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Bitte ${label} eingeben.` })
    .max(100, { error: "Höchstens 100 Zeichen erlaubt." });

// ---------------------------------------------------------------- Workspaces (FR-WS-01, 04, 05)

export const WorkspaceName = entityName("einen Workspace-Namen");

/** Body von `POST /api/workspaces`. */
export const CreateWorkspaceRequest = z.object({ name: WorkspaceName });
export type CreateWorkspaceRequest = z.infer<typeof CreateWorkspaceRequest>;

export const WorkspaceMember = z.object({
  userId: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  /** Handle für @mentions (eindeutig pro Instanz, aus dem Anzeigenamen abgeleitet). */
  handle: z.string(),
  role: WorkspaceRole,
});
export type WorkspaceMember = z.infer<typeof WorkspaceMember>;

/** Antwort von `GET /api/workspaces/:id`: der Workspace mit der eigenen Rolle und allen Mitgliedern. */
export const WorkspaceDetail = z.object({
  id: z.uuid(),
  name: z.string(),
  role: WorkspaceRole,
  members: z.array(WorkspaceMember),
});
export type WorkspaceDetail = z.infer<typeof WorkspaceDetail>;

/** Body von `PATCH /api/workspaces/:id/members/:userId`. */
export const UpdateMemberRoleRequest = z.object({ role: WorkspaceRole });
export type UpdateMemberRoleRequest = z.infer<typeof UpdateMemberRoleRequest>;

// ---------------------------------------------------------------- Einladungen (FR-SRV-07, FR-WS-02/03)

/** Rolle, die eine Einladung vergibt; Owner werden nicht per Link eingeladen. */
export const InvitationRole = z.enum(["member", "admin"]);
export type InvitationRole = z.infer<typeof InvitationRole>;

export const INVITATION_DEFAULT_EXPIRY_DAYS = 7;

/** Body von `POST /api/workspaces/:id/invitations`; alle Felder haben Standardwerte (Member, 7 Tage, 1 Nutzung). */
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
  /** Anzeigename des Erstellers; `null`, wenn das Konto nicht mehr existiert. */
  createdByName: z.string().nullable(),
  createdAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
  maxUses: z.number().int(),
  useCount: z.number().int(),
  revokedAt: IsoTimestamp.nullable(),
  status: InvitationStatus,
});
export type Invitation = z.infer<typeof Invitation>;

/** Antwort von `POST /api/workspaces/:id/invitations`: der volle Link wird nur hier einmalig ausgegeben. */
export const CreateInvitationResponse = z.object({ invitation: Invitation, link: z.string() });
export type CreateInvitationResponse = z.infer<typeof CreateInvitationResponse>;

export const InvitationListResponse = z.object({ invitations: z.array(Invitation) });
export type InvitationListResponse = z.infer<typeof InvitationListResponse>;

/** Antwort von `GET /api/invitations/:token` (öffentlich). */
export const InvitationPreview = z.object({
  instanceName: z.string(),
  workspaceName: z.string(),
  /** `true`, wenn die Anfrage keine gültige Session hat und der Beitritt ein neues Konto verlangt. */
  requiresRegistration: z.boolean(),
});
export type InvitationPreview = z.infer<typeof InvitationPreview>;

/** Konto-Angaben, mit denen eine Einladung ohne Anmeldung angenommen wird (einziger Registrierungsweg). */
export const InvitationRegistration = z.object({ email: Email, displayName: DisplayName, password: Password });
export type InvitationRegistration = z.infer<typeof InvitationRegistration>;
export type InvitationRegistrationInput = z.input<typeof InvitationRegistration>;

/** Body von `POST /api/invitations/:token/accept` für Angemeldete: leer. */
export const AcceptInvitationJoinRequest = z.object({});
export type AcceptInvitationJoinRequest = z.infer<typeof AcceptInvitationJoinRequest>;

/** Antwort von `POST /api/invitations/:token/accept`. */
export const AcceptInvitationResponse = z.object({
  user: UserProfile,
  workspaceId: z.uuid(),
  workspaceName: z.string(),
});
export type AcceptInvitationResponse = z.infer<typeof AcceptInvitationResponse>;

// ---------------------------------------------------------------- Projekte (FR-PRJ-01/02)

export const ProjectName = entityName("einen Projekt-Namen");

export const CreateProjectRequest = z.object({
  name: ProjectName,
  description: z
    .string()
    .trim()
    .max(2000, { error: "Höchstens 2000 Zeichen erlaubt." })
    .default(""),
});
export type CreateProjectRequest = z.infer<typeof CreateProjectRequest>;
export type CreateProjectRequestInput = z.input<typeof CreateProjectRequest>;

/**
 * Body von `DELETE /api/workspaces/:id/projects/:projectId`: Zur Sicherheit muss der Projektname genau so mitgeschickt
 * werden, wie er heisst (Leerzeichen am Rand zählen nicht). Nur Owner und Admins.
 */
export const DeleteProjectRequest = z.object({ confirmName: z.string().trim().min(1, { error: "Bitte den Projektnamen eintippen." }).max(200) });
export type DeleteProjectRequest = z.infer<typeof DeleteProjectRequest>;
export type DeleteProjectRequestInput = z.input<typeof DeleteProjectRequest>;

export const Project = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  name: z.string(),
  description: z.string(),
  createdAt: IsoTimestamp,
  archivedAt: IsoTimestamp.nullable(),
});
export type Project = z.infer<typeof Project>;

export const ProjectListResponse = z.object({ projects: z.array(Project) });
export type ProjectListResponse = z.infer<typeof ProjectListResponse>;

// ---------------------------------------------------------------- Repositories (FR-REPO-01/02)

/** Alias eines Repositories; dient im Runner als Ordnername (FR-REPO-02). */
export const REPOSITORY_ALIAS_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const RepositoryAlias = z.string().trim().regex(REPOSITORY_ALIAS_PATTERN, {
  error: "Nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 63 Zeichen, nicht mit Bindestrich beginnen.",
});

/** `git@host:pfad/repo.git` (SCP-Schreibweise), ohne Passwort und ohne Leerraum. */
const SCP_GIT_URL = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[A-Za-z0-9._~/-]+$/;

/**
 * Prüft, ob `value` eine zulässige Git-URL ist: `https://host/pfad`, `ssh://[benutzer@]host[:port]/pfad` oder
 * `git@host:pfad`. Zugangsdaten in der URL (`benutzer:passwort@`, Token) sind verboten, es werden keine Geheimnisse gespeichert.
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
  .refine(isValidGitUrl, { error: "Bitte eine https://- oder ssh-Adresse (z. B. git@github.com:firma/repo.git) ohne Zugangsdaten eingeben." });

export const DefaultBranch = z
  .string()
  .trim()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, { error: "Ungültiger Branch-Name." })
  .refine((value) => !value.includes("..") && !value.includes("//") && !value.endsWith("/") && !value.endsWith(".lock"), {
    error: "Ungültiger Branch-Name.",
  });

/** Body von `POST /api/workspaces/:id/projects/:projectId/repositories`. */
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

/** Antwort von `GET /api/workspaces/:id/projects/:projectId`. */
export const ProjectDetail = Project.extend({
  repositories: z.array(Repository),
  /** Die eingeschalteten Harness-Plugins des Projekts (z. B. `scratchpad` für den Reiter «Ablage»). */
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
]);
export type AuditAction = z.infer<typeof AuditAction>;

/** Betroffene Objekte einer Aktion, z. B. `{ userId, from, to }`; nur flache Werte. */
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
