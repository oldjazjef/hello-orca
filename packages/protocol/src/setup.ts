import { z } from "zod";
import { DisplayName, Email, Password } from "./auth.js";

/** Antwort von `GET /api/setup/status` (öffentlich). */
export const SetupStatus = z.object({ setupRequired: z.boolean(), setupTokenRequired: z.boolean() });
export type SetupStatus = z.infer<typeof SetupStatus>;

const requiredName = (label: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Bitte ${label} eingeben.` })
    .max(100, { error: "Höchstens 100 Zeichen erlaubt." });

/** Öffentliche Adresse der Instanz: http(s)-URL, ohne abschliessenden Schrägstrich gespeichert. */
export const PublicUrl = z
  .string()
  .trim()
  .pipe(z.url({ protocol: /^https?$/, error: "Bitte eine Adresse mit http:// oder https:// eingeben." }))
  .transform((value) => value.replace(/\/+$/, ""));

/** Setup-Code (`ORCA_SETUP_TOKEN` des Servers). */
export const SetupToken = z.string().trim().max(200, { error: "Höchstens 200 Zeichen erlaubt." });

/** Schritt 1 des Setup-Assistenten. */
export const SetupInstanceStep = z.object({ instanceName: requiredName("einen Instanz-Namen"), setupToken: SetupToken.optional() });
/** Schritt 2: Admin-Konto. */
export const SetupAdminStep = z.object({ adminEmail: Email, adminDisplayName: DisplayName, password: Password });
/** Schritt 3: Adresse bestätigen. */
export const SetupAddressStep = z.object({ publicUrl: PublicUrl });
/** Schritt 4: erster Workspace. */
export const SetupWorkspaceStep = z.object({ workspaceName: requiredName("einen Workspace-Namen") });

/** Body von `POST /api/setup`: alle Schritte des Assistenten zusammen. */
export const SetupRequest = z.object({
  ...SetupInstanceStep.shape,
  ...SetupAdminStep.shape,
  ...SetupAddressStep.shape,
  ...SetupWorkspaceStep.shape,
  /** Nur nötig, wenn der Server `ORCA_SETUP_TOKEN` gesetzt hat. */
  setupToken: SetupToken.optional(),
});
export type SetupRequest = z.infer<typeof SetupRequest>;
/** Eingabeform (vor Normalisierung), z. B. für Formulare. */
export type SetupRequestInput = z.input<typeof SetupRequest>;
