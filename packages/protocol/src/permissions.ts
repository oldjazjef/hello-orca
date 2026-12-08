import { z } from "zod";

// Berechtigungen pro Agent (FR-TEAM-02): wie viel die CLI im Runner ohne Rückfrage tun darf. Der Host übersetzt den
// Modus in Flags der jeweiligen CLI (siehe `apps/host/src/job-plan.ts` und `apps/host/src/codex-plan.ts`).

/**
 * Modus eines Agents:
 * - `read_only`: nur lesen, keine Änderungen; Jobs committen und pushen nie.
 * - `edit`: Dateien ändern und im Runner beliebige Befehle ausführen (Standard).
 * - `edit_and_run`: Dateien ändern, aber nur die in `allowedCommands` freigegebenen Befehle ausführen.
 * - `full`: alles erlaubt; nur in isolierten Runnern empfohlen. Nur Owner und Admins dürfen ihn setzen.
 */
export const PermissionMode = z.enum(["read_only", "edit", "edit_and_run", "full"]);
export type PermissionMode = z.infer<typeof PermissionMode>;

export const DEFAULT_PERMISSION_MODE: PermissionMode = "edit";

/** Höchstzahl freigegebener Befehlsprefixe je Agent. */
export const ALLOWED_COMMANDS_MAX = 50;
/** Höchstlänge eines freigegebenen Befehlsprefixes. */
export const ALLOWED_COMMAND_MAX_LENGTH = 200;

/**
 * Ein freigegebener Befehlsprefix, z. B. `pnpm test` oder `npm run build`. Erlaubt sind Buchstaben, Ziffern und die
 * Zeichen Leerzeichen, `.`, `_`, `/`, `:`, `=`, `@`, `+`, `-`. Zeilenumbrüche und Shell-Operatoren (`;`, `&`, `|`,
 * `$`, Anführungszeichen, Klammern, `*`) sind verboten, weil die CLI sonst mehr freigibt, als hier steht.
 */
export const AllowedCommand = z
  .string()
  .trim()
  .min(1, { error: "Ein freigegebener Befehl ist leer." })
  .max(ALLOWED_COMMAND_MAX_LENGTH, { error: `Höchstens ${String(ALLOWED_COMMAND_MAX_LENGTH)} Zeichen je Befehl erlaubt.` })
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._/:=@+-]*$/, {
    error: "Nur Buchstaben, Ziffern und die Zeichen Leerzeichen . _ / : = @ + - (keine Zeilenumbrüche, keine Shell-Operatoren).",
  });
export type AllowedCommand = z.infer<typeof AllowedCommand>;

/** Berechtigungen eines Agents; `allowedCommands` gilt nur im Modus `edit_and_run`. */
export const AgentPermissions = z.object({
  mode: PermissionMode,
  allowedCommands: z
    .array(AllowedCommand)
    .max(ALLOWED_COMMANDS_MAX, { error: `Höchstens ${String(ALLOWED_COMMANDS_MAX)} Befehle erlaubt.` })
    .default([]),
});
export type AgentPermissions = z.infer<typeof AgentPermissions>;

/** Berechtigungen, wie sie ein Agent ohne Angabe bekommt. */
export const DEFAULT_AGENT_PERMISSIONS: AgentPermissions = { mode: DEFAULT_PERMISSION_MODE, allowedCommands: [] };
