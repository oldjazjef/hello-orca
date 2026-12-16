import { ForbiddenException } from "@nestjs/common";
import type { PermissionMode, WorkspaceRole } from "@orca/protocol";
import { MANAGER_ROLES } from "../workspaces/workspace-access.guard.js";

/** An agent whose permission is to be set; `id` only for existing project agents. */
export interface PermissionRequest {
  readonly id: string | undefined;
  readonly mode: PermissionMode;
}

/**
 * Only owners and admins may set the mode `full` (step 7a). A member may keep saving an existing `full` agent
 * unchanged (`alreadyFull`), but not create a new or switched `full` agent.
 */
export function assertMayGrantFull(role: WorkspaceRole, requested: readonly PermissionRequest[], alreadyFull: ReadonlySet<string> = new Set<string>()): void {
  if (MANAGER_ROLES.includes(role)) {
    return;
  }
  const grantsFull = requested.some((request) => request.mode === "full" && (request.id === undefined || !alreadyFull.has(request.id)));
  if (grantsFull) {
    throw new ForbiddenException("Only owners and admins may set the mode \"Everything allowed\".");
  }
}
