import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Anmeldungen der Agent-CLIs auf einem Host (Claude, Codex, GitHub): Status sehen und direkt in hello-orca anmelden.
//
// Die Zugangsdaten selbst bleiben immer auf dem Host. Über den Server laufen nur der Status (angemeldet, läuft ab,
// abgelaufen), der Anmeldelink des Anbieters, ein einmaliger Gerätecode (Codex, GitHub) und der Bestätigungscode, den
// Claude nach dem Anmelden im Browser anzeigt. Letzterer wird nur weitergereicht und nirgends gespeichert.

/** Anbieter, bei denen sich ein Host anmelden kann. `github` ist keine Capability, sondern der Login für Push und PRs. */
export const LoginProvider = z.enum(["claude", "codex", "github"]);
export type LoginProvider = z.infer<typeof LoginProvider>;

/** Anzeigename je Anbieter. */
export const LOGIN_PROVIDER_LABELS: Readonly<Record<LoginProvider, string>> = {
  claude: "Claude",
  codex: "Codex",
  github: "GitHub",
};

/** Der Anbieter, dessen Login eine Capability braucht; `undefined` für Capabilities ohne Login (z. B. `gpu`). */
export function loginProviderOfCapability(capability: string): LoginProvider | undefined {
  return capability === "claude" || capability === "codex" ? capability : undefined;
}

/**
 * Woher der Runner den Login nimmt: `orca` = in hello-orca angemeldet (eigener Login des Hosts, unabhängig vom Terminal),
 * `host` = Login der CLI auf dem Rechner (wird vor jedem Job frisch übernommen), `none` = keiner gefunden.
 */
export const LoginSource = z.enum(["orca", "host", "none"]);
export type LoginSource = z.infer<typeof LoginSource>;

/**
 * Zustand: `ok`; `expiring` (läuft in den nächsten Tagen ab); `expired` (abgelaufen oder vom Anbieter abgewiesen: Jobs
 * dieser Capability warten auf diesem Host, bis neu angemeldet ist); `missing` (kein Login gefunden).
 */
export const LoginState = z.enum(["ok", "expiring", "expired", "missing"]);
export type LoginState = z.infer<typeof LoginState>;

/** Ab so vielen Tagen vor Ablauf gilt ein Login als `expiring`. */
export const LOGIN_EXPIRING_DAYS = 14;

/** Status eines Anbieters auf einem Host; enthält nie Zugangsdaten. */
export const AgentLoginStatus = z.object({
  provider: LoginProvider,
  source: LoginSource,
  state: LoginState,
  /** Konto, soweit bekannt (E-Mail oder GitHub-Benutzername). */
  account: z.string().max(200).optional(),
  /** Ablauf des Logins, soweit bekannt (Claude: hello-orca-Token ein Jahr). */
  expiresAt: IsoTimestamp.optional(),
  /** Seit wann der Login abgewiesen wird (`expired`). */
  rejectedAt: IsoTimestamp.optional(),
  /** Kurzer Hinweis für Menschen (deutsch), z. B. der Grund der Abweisung. */
  detail: z.string().max(500).optional(),
});
export type AgentLoginStatus = z.infer<typeof AgentLoginStatus>;

/** Zustand eines Anmeldeablaufs. */
export const LoginFlowState = z.enum(["starting", "waiting", "verifying", "succeeded", "failed", "cancelled"]);
export type LoginFlowState = z.infer<typeof LoginFlowState>;

/** Ein Ablauf ist beendet, wenn er erfolgreich, fehlgeschlagen oder abgebrochen ist. */
export function isFinishedLoginFlow(state: LoginFlowState): boolean {
  return state === "succeeded" || state === "failed" || state === "cancelled";
}

/** Höchstlänge des Bestätigungscodes (Claude zeigt nach dem Anmelden einen langen Code mit `#` an). */
export const LOGIN_CODE_MAX_LENGTH = 1000;

/** Bestätigungscode, den die Person nach dem Anmelden im Browser in hello-orca einfügt. */
export const LoginCode = z
  .string()
  .trim()
  .min(1, { error: "Bitte den Code einfügen." })
  .max(LOGIN_CODE_MAX_LENGTH, { error: "Der Code ist zu lang." })
  .regex(/^[\x21-\x7e]+$/, { error: "Der Code enthält ungültige Zeichen." });

/** Nur https-Links der Anbieter werden als Anmeldelink angezeigt. */
export const LoginUrl = z
  .url()
  .max(2000)
  .refine((value) => value.startsWith("https://"), { error: "Nur https-Links." });

/** Felder eines Ablaufs, die der Host meldet. */
export const LoginFlowFields = z.object({
  state: LoginFlowState,
  /** Seite des Anbieters, auf der sich die Person anmeldet. */
  url: LoginUrl.optional(),
  /** Gerätecode, den die Person auf dieser Seite eingibt (Codex, GitHub). */
  userCode: z
    .string()
    .regex(/^[A-Za-z0-9-]{4,20}$/)
    .optional(),
  /** Muss die Person nach dem Anmelden einen Code zurück in hello-orca einfügen (Claude)? */
  needsCode: z.boolean(),
  /** Bei `failed` der Grund (deutsch). */
  error: z.string().max(1000).optional(),
});
export type LoginFlowFields = z.infer<typeof LoginFlowFields>;

/** Ein Anmeldeablauf, wie ihn das Web-UI sieht. */
export const LoginFlow = LoginFlowFields.extend({
  id: z.uuid(),
  hostId: z.uuid(),
  provider: LoginProvider,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type LoginFlow = z.infer<typeof LoginFlow>;

/** Body von `POST /api/workspaces/:id/hosts/:hostId/logins`. */
export const StartLoginRequest = z.object({ provider: LoginProvider });
export type StartLoginRequest = z.infer<typeof StartLoginRequest>;

/** Body von `POST /api/workspaces/:id/hosts/:hostId/logins/:flowId/code`. */
export const SubmitLoginCodeRequest = z.object({ code: LoginCode });
export type SubmitLoginCodeRequest = z.infer<typeof SubmitLoginCodeRequest>;
