import type { WorkspaceRole } from "@orca/protocol";

export const ROLE_LABELS: Record<WorkspaceRole, string> = { owner: "Owner", admin: "Admin", member: "Mitglied" };

export const ALL_ROLES: readonly WorkspaceRole[] = ["owner", "admin", "member"];
