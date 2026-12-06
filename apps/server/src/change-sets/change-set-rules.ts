import type { ChangeSetStatus, MergeOutcomeStatus, PullRequestState } from "@orca/protocol";
import type { JobRepositoryRow } from "../db/schema.js";

/** Die Nummer des Pull Requests aus seiner URL (`https://github.com/o/r/pull/7` → 7); `null`, wenn es keine PR-URL ist. */
export function pullRequestNumber(url: string | null): number | null {
  if (url === null) {
    return null;
  }
  const match = /\/pull\/(\d+)\/?$/.exec(url);
  const digits = match?.[1] ?? "";
  return /^[1-9]\d*$/.test(digits) ? Number(digits) : null;
}

/**
 * Die Repositories, die ein Change Set bilden: alle, die der Runner gepusht hat (FR-MERGE-01). Repositories ohne
 * Änderungen haben keinen PR und gehören nicht dazu.
 */
export function changeSetMembers(repositories: readonly JobRepositoryRow[]): JobRepositoryRow[] {
  return repositories.filter((repository) => repository.pushed);
}

/** Orca kann nur mergen, wenn jedes gepushte Repository einen Pull Request hat (sonst „manuell mergen“). */
export function mergeableByOrca(members: readonly JobRepositoryRow[]): boolean {
  return members.length > 0 && members.every((member) => member.prNumber !== null);
}

/**
 * Bereit zur Freigabe: jeder PR ist offen und GitHub meldet ihn als mergebar (FR-NOTI-01). Nur dann wird die
 * Mitteilung an den Job-Ersteller geschrieben.
 */
export function isReadyForApproval(members: readonly JobRepositoryRow[]): boolean {
  return mergeableByOrca(members) && members.every((member) => member.prState === "open" && member.mergeable === true);
}

/**
 * Reihenfolge der Repositories nach der Merge-Reihenfolge des Projekts (FR-MERGE-04). Nicht genannte Repositories
 * folgen alphabetisch.
 */
export function inMergeOrder(members: readonly JobRepositoryRow[], mergeOrder: readonly string[]): JobRepositoryRow[] {
  const rank = (alias: string): number => {
    const index = mergeOrder.indexOf(alias);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...members].sort((a, b) => rank(a.alias) - rank(b.alias) || a.alias.localeCompare(b.alias));
}

/**
 * Status nach einer Aktualisierung der PRs (`prStatus`). Während eines Merge-Laufs (`approved`, `merging`) ändert sich
 * der Status nicht; ein bereits teilweise gemergtes Change Set bleibt so, bis der Rest geklärt ist.
 */
export function statusAfterRefresh(current: ChangeSetStatus, members: readonly JobRepositoryRow[], orcaMergeable: boolean): ChangeSetStatus {
  if (current === "approved" || current === "merging") {
    return current;
  }
  if (members.some((member) => member.prState === "closed")) {
    return "closed";
  }
  if (members.some((member) => member.prState === "conflict")) {
    return "conflict";
  }
  if (orcaMergeable && members.length > 0 && members.every((member) => member.prState === "merged")) {
    return "merged";
  }
  if (current === "partially_merged") {
    return current;
  }
  return "open";
}

/** Status nach einem Merge-Lauf (`mergeResult`). */
export function statusAfterMerge(outcome: MergeOutcomeStatus): ChangeSetStatus {
  return outcome;
}

/** Kurzer deutscher Name eines PR-Zustands für Chat-Nachrichten. */
export function prStateLabel(state: PullRequestState | null): string {
  switch (state) {
    case "open":
      return "offen";
    case "merged":
      return "gemergt";
    case "closed":
      return "geschlossen";
    case "conflict":
      return "Konflikt";
    case "unknown":
      return "unbekannt";
    case null:
      return "kein Pull Request";
  }
}

/** Deutscher Name eines Change-Set-Zustands für Chat und Fehlermeldungen. */
export function changeSetStatusLabel(status: ChangeSetStatus): string {
  switch (status) {
    case "open":
      return "offen";
    case "approved":
      return "freigegeben";
    case "merging":
      return "wird gemergt";
    case "merged":
      return "gemergt";
    case "partially_merged":
      return "teilweise gemergt";
    case "conflict":
      return "Konflikt";
    case "failed":
      return "fehlgeschlagen";
    case "closed":
      return "geschlossen";
  }
}
