import type { WorkspaceRole } from "@orca/protocol";
import { t } from "../i18n/i18n";

/** Role names in the active language (read inside a template or `computed` to follow language changes). */
export const ROLE_LABELS: Readonly<Record<WorkspaceRole, string>> = {
  get owner() {
    return t("workspace.roles.owner");
  },
  get admin() {
    return t("workspace.roles.admin");
  },
  get member() {
    return t("workspace.roles.member");
  },
};

export const ALL_ROLES: readonly WorkspaceRole[] = ["owner", "admin", "member"];
