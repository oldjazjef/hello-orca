import { z } from "zod";

/** Minimum length for passwords (FR-AUTH-01). */
export const PASSWORD_MIN_LENGTH = 10;
/** Upper limit so nobody can force the server to hash huge passwords. */
export const PASSWORD_MAX_LENGTH = 200;

/** Email address, normalized to lowercase without whitespace. */
export const Email = z.string().trim().toLowerCase().pipe(z.email({ error: "Please enter a valid email address." }));

export const DisplayName = z
  .string()
  .trim()
  .min(1, { error: "Please enter a name." })
  .max(100, { error: "The name may be at most 100 characters long." });

export const Password = z
  .string()
  .min(PASSWORD_MIN_LENGTH, { error: `The password must be at least ${String(PASSWORD_MIN_LENGTH)} characters long.` })
  .max(PASSWORD_MAX_LENGTH, { error: `The password may be at most ${String(PASSWORD_MAX_LENGTH)} characters long.` });

/** Role of a user in a workspace. */
export const WorkspaceRole = z.enum(["owner", "admin", "member"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

/**
 * Kind of client a session was signed in with. `app` is the mobile app (Flutter); everything else (browser, desktop)
 * is `web`. Fixed at sign-in and stored with the session; projects with remote work turned off reject writes of
 * `app` sessions (see `Project.remoteWorkAllowed`).
 */
export const SessionClient = z.enum(["web", "app"]);
export type SessionClient = z.infer<typeof SessionClient>;

/** Body of `POST /api/auth/login`. The password is not checked for minimum length here. */
export const LoginRequest = z.object({
  email: Email,
  password: z.string().min(1, { error: "Please enter a password." }).max(PASSWORD_MAX_LENGTH),
  /** Kind of client; the mobile app sends `app`. Missing means `web`, unless the request comes from a Dart HTTP client. */
  client: SessionClient.optional(),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

/** Body of `POST /api/auth/password`: the new password follows the same rules as at setup. */
export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1, { error: "Please enter the current password." }).max(PASSWORD_MAX_LENGTH),
  newPassword: Password,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

/** Signed-in user (response of `GET /api/auth/me`, `POST /api/auth/login`, `POST /api/setup`). */
export const UserProfile = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  isInstanceAdmin: z.boolean(),
});
export type UserProfile = z.infer<typeof UserProfile>;

/** Workspace from a member's point of view. */
export const WorkspaceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  role: WorkspaceRole,
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

/** Response of `GET /api/workspaces`. */
export const WorkspaceListResponse = z.object({
  workspaces: z.array(WorkspaceSummary),
});
export type WorkspaceListResponse = z.infer<typeof WorkspaceListResponse>;

/** Response of `POST /api/auth/logout` and `/logout-all`. */
export const LogoutResponse = z.object({ ok: z.literal(true) });
export type LogoutResponse = z.infer<typeof LogoutResponse>;
