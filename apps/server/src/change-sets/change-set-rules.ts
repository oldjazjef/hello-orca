import type { ChangeSetStatus, MergeOutcomeStatus, PlanStatus, PullRequestState } from "@orca/protocol";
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

/** hello-orca kann nur mergen, wenn jedes gepushte Repository einen Pull Request hat (sonst „manuell mergen“). */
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

/** Was `autoMergeDecision` von einem Repository des Change Sets wissen muss. */
export type AutoMergeMember = Pick<JobRepositoryRow, "alias" | "prNumber" | "prState" | "mergeable" | "checks">;

/** Worauf ein wartendes Change Set wartet: auf den Plan (kein Nachfragen nötig, der Plan stösst es an) oder auf GitHub (regelmässig neu abfragen). */
export type AutoMergeWait = "plan" | "github";

/**
 * Entscheidung des Auto-Merges: `merge` (jetzt mergen), `wait` (später erneut prüfen, `reason` für das Protokoll) oder
 * `blocked` (hello-orca mergt nicht; `reason` ist der Grund als Satzende für den Chat, z. B. «hello» hat einen Merge-Konflikt).
 */
export type AutoMergeDecision =
  | { readonly kind: "merge" }
  | { readonly kind: "wait"; readonly reason: string; readonly until: AutoMergeWait }
  | { readonly kind: "blocked"; readonly reason: string };

/**
 * Soll hello-orca ein offenes Change Set selbst mergen? Reine Funktion über den PR-Stand der Repositories und den Stand des
 * Plans (`null`: der Job gehört zu keinem Plan).
 *
 * - Plan: erst bei `done`; `failed` und `rejected` blockieren, ein laufender Plan wartet (bevor der PR-Stand zählt,
 *   denn spätere Teilaufgaben können einen Zwischenstand noch ändern).
 * - Blockiert: kein PR, PR geschlossen oder bereits gemergt, Konflikt, rote Checks. Das hat Vorrang vor Warten, damit
 *   ein Konflikt in einem Repository nicht hinter laufenden Checks eines anderen verschwindet.
 * - Warten: Mergeability noch unbekannt oder Checks laufen.
 * - Unbekannte Checks (`null`, Host ohne Check-Abfrage) zählen wie `none`: hello-orca wartet nicht darauf; die Prüfung
 *   beim Merge selbst (`gh pr merge`, Pflichtprüfungen von GitHub) bleibt als Schutz bestehen.
 */
export function autoMergeDecision(members: readonly AutoMergeMember[], planStatus: PlanStatus | null): AutoMergeDecision {
  if (planStatus === "failed" || planStatus === "rejected") {
    return { kind: "blocked", reason: "der Plan ist nicht vollständig abgeschlossen" };
  }
  if (planStatus !== null && planStatus !== "done") {
    return { kind: "wait", reason: "der Plan läuft noch", until: "plan" };
  }
  const withoutPr = members.find((member) => member.prNumber === null);
  if (members.length === 0 || withoutPr !== undefined) {
    return { kind: "blocked", reason: withoutPr === undefined ? "es enthält keine Änderungen" : `«${withoutPr.alias}» hat keinen Pull Request` };
  }
  const closed = members.find((member) => member.prState === "closed");
  if (closed !== undefined) {
    return { kind: "blocked", reason: `der Pull Request von «${closed.alias}» ist geschlossen` };
  }
  const merged = members.find((member) => member.prState === "merged");
  if (merged !== undefined) {
    return { kind: "blocked", reason: `der Pull Request von «${merged.alias}» ist bereits gemergt` };
  }
  const conflict = members.find((member) => member.prState === "conflict" || member.mergeable === false);
  if (conflict !== undefined) {
    return { kind: "blocked", reason: conflictReason(conflict.alias) };
  }
  const failing = members.find((member) => member.checks === "failing");
  if (failing !== undefined) {
    return { kind: "blocked", reason: `Checks in «${failing.alias}» sind rot` };
  }
  const unknown = members.find((member) => member.prState !== "open" || member.mergeable !== true);
  if (unknown !== undefined) {
    return { kind: "wait", reason: `der Merge-Status von «${unknown.alias}» ist noch unbekannt`, until: "github" };
  }
  const pending = members.find((member) => member.checks === "pending");
  if (pending !== undefined) {
    return { kind: "wait", reason: `Checks in «${pending.alias}» laufen noch`, until: "github" };
  }
  return { kind: "merge" };
}

/** Grund im Chat, wenn ein Repository einen Merge-Konflikt hat (gleich formuliert, damit hello-orca ihn nur einmal meldet). */
export function conflictReason(alias: string): string {
  return `«${alias}» hat einen Merge-Konflikt`;
}

/** Nach dieser Zeit seit der Erstellung gibt der Auto-Merge das Warten auf Checks auf und meldet es einmal. */
export const AUTO_MERGE_GIVE_UP_MS = 2 * 60 * 60 * 1000;

/** Der Grund, der nach dem Aufgeben im Chat steht (und als `autoMergeNotice` gespeichert wird). */
export const AUTO_MERGE_GIVE_UP_REASON = "es wartet seit 2 Stunden auf Checks, bitte selbst prüfen";

/** Ob ein Change Set, das auf Checks wartet, aufgegeben wird: `AUTO_MERGE_GIVE_UP_MS` seit der Erstellung sind vorbei. */
export function autoMergeGivenUp(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() >= AUTO_MERGE_GIVE_UP_MS;
}
