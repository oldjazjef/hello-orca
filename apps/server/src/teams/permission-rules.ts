import { ForbiddenException } from "@nestjs/common";
import type { PermissionMode, WorkspaceRole } from "@orca/protocol";
import { MANAGER_ROLES } from "../workspaces/workspace-access.guard.js";

/** Ein Agent, dessen Berechtigung gesetzt werden soll; `id` nur bei bestehenden Projekt-Agents. */
export interface PermissionRequest {
  readonly id: string | undefined;
  readonly mode: PermissionMode;
}

/**
 * Nur Owner und Admins dürfen den Modus `full` setzen (Schritt 7a). Ein Mitglied darf einen bestehenden `full`-Agent
 * unverändert weiter speichern (`alreadyFull`), aber keinen neuen oder umgestellten `full`-Agent anlegen.
 */
export function assertMayGrantFull(role: WorkspaceRole, requested: readonly PermissionRequest[], alreadyFull: ReadonlySet<string> = new Set<string>()): void {
  if (MANAGER_ROLES.includes(role)) {
    return;
  }
  const grantsFull = requested.some((request) => request.mode === "full" && (request.id === undefined || !alreadyFull.has(request.id)));
  if (grantsFull) {
    throw new ForbiddenException("Nur Owner und Admins dürfen den Modus «Alles erlaubt» setzen.");
  }
}
