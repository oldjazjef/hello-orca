import type { KnowledgeConfidentiality, KnowledgeScope, KnowledgeShareWith, KnowledgeSourceKind, KnowledgeStatus, WorkspaceRole } from "@orca/protocol";

// Who sees which knowledge. These are the pure rules; `KnowledgeService.visibleCondition` expresses the same rules in SQL
// (the e2e tests check both agree). A project sees: its own base, its workspace's base, the instance base and the bases
// of other projects of the same workspace that share with it. `project_only` entries never leave their project, and
// agents never see rejected entries.

/** Sharing settings of the project that owns a base. */
export interface SharingSettings {
  readonly shareWith: KnowledgeShareWith;
  readonly shareProjectIds: readonly string[];
}

/** The default: share with nobody. */
export const NO_SHARING: SharingSettings = { shareWith: "none", shareProjectIds: [] };

/** Whether a project shares its knowledge with the viewing project. */
export function sharesWith(settings: SharingSettings, viewerProjectId: string): boolean {
  return settings.shareWith === "all" || (settings.shareWith === "selected" && settings.shareProjectIds.includes(viewerProjectId));
}

/** Where an entry lives. For a project base, `workspaceId` is the workspace of the owning project. */
export interface EntryPlacement {
  readonly scope: KnowledgeScope;
  /** The owning project of a project base. */
  readonly projectId: string | null;
  readonly workspaceId: string | null;
  readonly confidentiality: KnowledgeConfidentiality;
  readonly status: KnowledgeStatus;
}

/** Who looks: a project; agents additionally never see rejected entries. */
export interface KnowledgeViewer {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly agent: boolean;
}

/** Whether the viewer sees the entry; `ownerSharing` are the settings of the project that owns the entry's base. */
export function isEntryVisible(entry: EntryPlacement, viewer: KnowledgeViewer, ownerSharing: SharingSettings = NO_SHARING): boolean {
  if (viewer.agent && entry.status === "rejected") {
    return false;
  }
  if (entry.scope === "project" && entry.projectId === viewer.projectId) {
    return true;
  }
  if (entry.confidentiality === "project_only") {
    return false;
  }
  switch (entry.scope) {
    case "instance":
      return true;
    case "workspace":
      return entry.workspaceId === viewer.workspaceId;
    case "project":
      return entry.workspaceId === viewer.workspaceId && sharesWith(ownerSharing, viewer.projectId);
  }
}

/**
 * Whether an entry may be handed to an external consumer (the later external MCP endpoint): only approved entries that
 * are neither `project_only` nor `no_external`.
 */
export function isEntryExternal(entry: Pick<EntryPlacement, "confidentiality" | "status">): boolean {
  return entry.status === "approved" && entry.confidentiality === "normal";
}

/** Who may review proposed entries of a project. */
export function mayReview(reviewers: "owner_admin" | "members", role: WorkspaceRole): boolean {
  return reviewers === "members" || role === "owner" || role === "admin";
}

/** Whether entries from this source are approved without a review. */
export function isTrustedSource(trusted: readonly KnowledgeSourceKind[], kind: KnowledgeSourceKind, options: { readonly authorIsManager?: boolean } = {}): boolean {
  if (!trusted.includes(kind)) {
    return false;
  }
  // A chat message only counts if an owner or admin wrote it.
  return kind === "chat_message" ? options.authorIsManager === true : true;
}
