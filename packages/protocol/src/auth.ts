import { z } from "zod";

/** Mindestlänge für Passwörter (FR-AUTH-01). */
export const PASSWORD_MIN_LENGTH = 10;
/** Obergrenze, damit niemand den Server mit riesigen Passwörtern zum Hashen zwingt. */
export const PASSWORD_MAX_LENGTH = 200;

/** E-Mail-Adresse, normalisiert auf Kleinbuchstaben ohne Leerraum. */
export const Email = z.string().trim().toLowerCase().pipe(z.email({ error: "Bitte eine gültige E-Mail-Adresse eingeben." }));

export const DisplayName = z
  .string()
  .trim()
  .min(1, { error: "Bitte einen Namen eingeben." })
  .max(100, { error: "Der Name darf höchstens 100 Zeichen lang sein." });

export const Password = z
  .string()
  .min(PASSWORD_MIN_LENGTH, { error: `Das Passwort muss mindestens ${String(PASSWORD_MIN_LENGTH)} Zeichen lang sein.` })
  .max(PASSWORD_MAX_LENGTH, { error: `Das Passwort darf höchstens ${String(PASSWORD_MAX_LENGTH)} Zeichen lang sein.` });

/** Rolle eines Benutzers in einem Workspace. */
export const WorkspaceRole = z.enum(["owner", "admin", "member"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

/** Body von `POST /api/auth/login`. Das Passwort wird hier nicht auf Mindestlänge geprüft. */
export const LoginRequest = z.object({
  email: Email,
  password: z.string().min(1, { error: "Bitte ein Passwort eingeben." }).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

/** Body von `POST /api/auth/password`: das neue Passwort folgt denselben Regeln wie bei der Einrichtung. */
export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1, { error: "Bitte das aktuelle Passwort eingeben." }).max(PASSWORD_MAX_LENGTH),
  newPassword: Password,
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

/** Angemeldeter Benutzer (Antwort von `GET /api/auth/me`, `POST /api/auth/login`, `POST /api/setup`). */
export const UserProfile = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  isInstanceAdmin: z.boolean(),
});
export type UserProfile = z.infer<typeof UserProfile>;

/** Workspace aus Sicht eines Mitglieds. */
export const WorkspaceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  role: WorkspaceRole,
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

/** Antwort von `GET /api/workspaces`. */
export const WorkspaceListResponse = z.object({
  workspaces: z.array(WorkspaceSummary),
});
export type WorkspaceListResponse = z.infer<typeof WorkspaceListResponse>;

/** Antwort von `POST /api/auth/logout` und `/logout-all`. */
export const LogoutResponse = z.object({ ok: z.literal(true) });
export type LogoutResponse = z.infer<typeof LogoutResponse>;
