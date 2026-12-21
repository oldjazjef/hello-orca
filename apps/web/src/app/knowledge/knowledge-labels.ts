import type {
  KnowledgeActor,
  KnowledgeConfidentiality,
  KnowledgeEdgeKind,
  KnowledgeEntry,
  KnowledgeKind,
  KnowledgeProactivity,
  KnowledgeReviewers,
  KnowledgeScopeFilter,
  KnowledgeShareWith,
  KnowledgeSourceKind,
  KnowledgeStatus,
} from "@orca/protocol";
import { t } from "../i18n/i18n";
import type { PillVariant } from "../ui/pill";
import type { KnowledgeBase } from "./knowledge-api";

export const KIND_VARIANT: Readonly<Record<KnowledgeKind, PillVariant>> = {
  requirement: "info",
  decision: "purple",
  rule: "warning",
  fact: "neutral",
  content: "neutral",
  concept: "info",
};

export const STATUS_VARIANT: Readonly<Record<KnowledgeStatus, PillVariant>> = {
  proposed: "warning",
  approved: "success",
  rejected: "danger",
  outdated: "neutral",
  superseded: "neutral",
};

export function kindLabel(kind: KnowledgeKind): string {
  return t(`knowledge.kinds.${kind}`);
}

export function statusLabel(status: KnowledgeStatus): string {
  return t(`knowledge.statuses.${status}`);
}

export function sourceKindLabel(kind: KnowledgeSourceKind): string {
  return t(`knowledge.sourceKinds.${kind}`);
}

export function edgeLabel(kind: KnowledgeEdgeKind, direction: "out" | "in"): string {
  return direction === "out" ? t(`knowledge.edgeOut.${kind}`) : t(`knowledge.edgeIn.${kind}`);
}

/** Name of an actor; agents already carry "Agent (job #12)", hello-orca itself is translated. */
export function actorName(actor: KnowledgeActor): string {
  return actor.kind === "system" ? t("knowledge.actors.system") : actor.name;
}

/** Splits a comma-separated tag text into clean tags without duplicates. */
export function parseTags(text: string): string[] {
  return [...new Set(text.split(",").map((tag) => tag.trim()).filter((tag) => tag !== ""))];
}

/** Where an entry lives, relative to the base that shows it: the label for the scope badge. */
export function scopeLabel(entry: Pick<KnowledgeEntry, "scope" | "projectId">, base: KnowledgeBase): string | undefined {
  if (entry.scope === "workspace") {
    return base.kind === "workspace" ? undefined : t("knowledge.scopes.workspace");
  }
  if (entry.scope === "instance") {
    return base.kind === "instance" ? undefined : t("knowledge.scopes.instance");
  }
  return base.kind === "project" && entry.projectId !== base.projectId ? t("knowledge.scopes.other") : undefined;
}

/** Whether the entry lives in the base the view works on (so it can be changed there). */
export function isOwnEntry(entry: Pick<KnowledgeEntry, "scope" | "projectId">, base: KnowledgeBase): boolean {
  switch (base.kind) {
    case "project":
      return entry.scope === "project" && entry.projectId === base.projectId;
    case "workspace":
      return entry.scope === "workspace";
    case "instance":
      return entry.scope === "instance";
  }
}

/** What the signed-in person may do in a knowledge view. */
export interface KnowledgeRights {
  /** May create entries directly (or, in a project, create proposals). */
  readonly canCreate: boolean;
  /** May approve, reject, merge and change the status of entries in the base. */
  readonly canReview: boolean;
  /** Owners and admins may promote project entries to the workspace. */
  readonly canPromoteWorkspace: boolean;
  /** Instance admins may promote to the instance. */
  readonly canPromoteInstance: boolean;
  readonly userId: string | null;
}

export const NO_RIGHTS: KnowledgeRights = { canCreate: false, canReview: false, canPromoteWorkspace: false, canPromoteInstance: false, userId: null };

/** Reviewers change anything in their base, everybody else only their own proposals. */
export function canEditEntry(entry: Pick<KnowledgeEntry, "scope" | "projectId" | "status" | "createdBy">, base: KnowledgeBase, rights: KnowledgeRights): boolean {
  if (!isOwnEntry(entry, base)) {
    return false;
  }
  if (rights.canReview) {
    return true;
  }
  return base.kind === "project" && entry.status === "proposed" && entry.createdBy.kind === "user" && entry.createdBy.userId !== null && entry.createdBy.userId === rights.userId;
}

/** Link target for a source: chat messages, jobs and references lead into the app, URLs open as given. */
export type SourceLink = { readonly kind: "external"; readonly href: string } | { readonly kind: "chat"; readonly messageId: string } | { readonly kind: "reference"; readonly slug: string } | { readonly kind: "job"; readonly jobId: string | null } | { readonly kind: "entry"; readonly entryId: string };

export function sourceLink(source: { readonly kind: KnowledgeSourceKind; readonly ref: string; readonly url: string | null }): SourceLink | undefined {
  if (source.url !== null && /^https?:\/\//i.test(source.url)) {
    return { kind: "external", href: source.url };
  }
  switch (source.kind) {
    case "manual": {
      const match = /^entry:([0-9a-f-]{36})$/i.exec(source.ref);
      return match?.[1] === undefined ? undefined : { kind: "entry", entryId: match[1] };
    }
    case "chat_message":
    case "human_answer":
      return /^[0-9a-f-]{36}$/i.test(source.ref) ? { kind: "chat", messageId: source.ref } : undefined;
    case "reference":
      return { kind: "reference", slug: source.ref.replace(/^references\//, "").replace(/\/.*$/, "") };
    case "job":
      return { kind: "job", jobId: /^[0-9a-f-]{36}$/i.test(source.ref) ? source.ref : null };
    default:
      return undefined;
  }
}

export function confidentialityLabel(value: KnowledgeConfidentiality): string {
  return t(`knowledge.confidentialities.${value}`);
}

export function scopeFilterLabel(value: KnowledgeScopeFilter): string {
  return t(`knowledge.scopeFilter.${value}`);
}

export function proactivityLabel(value: KnowledgeProactivity): string {
  return t(`knowledge.settings.proactivityLevels.${value}`);
}

export function proactivityHint(value: KnowledgeProactivity): string {
  return t(`knowledge.settings.proactivityHints.${value}`);
}

export function reviewersLabel(value: KnowledgeReviewers): string {
  return t(`knowledge.settings.reviewersOptions.${value}`);
}

export function shareWithLabel(value: KnowledgeShareWith): string {
  return t(`knowledge.settings.shareWithOptions.${value}`);
}
