import type { MergeMethod, PullRequestState } from "@orca/protocol";
import { z } from "zod";

// Reine Funktionen für Change Sets: Argumentlisten für `gh` (ohne Shell), Auswertung der JSON-Antworten von `gh` und
// die Einstufung eines PRs (mergebar, Konflikt, blockiert). Nichts hier führt etwas aus; das macht `ChangeSetExecutor`.

/** Antwort von `gh pr view <n> --json state,mergeable,mergeStateStatus`. Unbekannte Werte werden nicht erzwungen. */
export const GhPrView = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  mergeStateStatus: z.string(),
});
export type GhPrView = z.infer<typeof GhPrView>;

/** Antwort von `gh pr view <n> --json state,mergeCommit` nach dem Merge; der Merge-Commit fehlt, wenn GitHub ihn nicht liefert. */
export const GhMergedPrView = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  mergeCommit: z.object({ oid: z.string().regex(/^[0-9a-f]{40}$/) }).nullable(),
});
export type GhMergedPrView = z.infer<typeof GhMergedPrView>;

/** Antwort von `gh pr view <branch> --json url` (Konfliktjob: der PR des Branches). */
export const GhPrUrl = z.object({ url: z.string().regex(/^https:\/\/github\.com\/[^\s]+\/pull\/\d+$/).max(500) });
export type GhPrUrl = z.infer<typeof GhPrUrl>;

/** Eine Zeile der Einstufung eines PRs vor dem Merge. */
export interface PrCheck {
  readonly prState: PullRequestState;
  readonly mergeable: boolean | null;
  /** Grund, warum der PR jetzt nicht gemergt werden darf; `undefined`, wenn er mergebar ist. */
  readonly blocker: string | undefined;
  /** `true`, wenn der Merge zu einem Konflikt führt (dann wird nichts gemergt). */
  readonly conflict: boolean;
}

/** Argumente für `gh pr view <n>` im Repository; Zustand und Mergeability (FR-CHAT-06). */
export function prViewArgv(prNumber: number): string[] {
  return ["gh", "pr", "view", String(prNumber), "--json", "state,mergeable,mergeStateStatus"];
}

/** Argumente für `gh pr view <n>` nach dem Merge: Zustand und Merge-Commit. */
export function prMergedViewArgv(prNumber: number): string[] {
  return ["gh", "pr", "view", String(prNumber), "--json", "state,mergeCommit"];
}

/** Argumente für `gh pr merge <n> --<methode>`; der Branch bleibt erhalten (FR-JOB-05). */
export function prMergeArgv(prNumber: number, method: MergeMethod): string[] {
  return ["gh", "pr", "merge", String(prNumber), `--${method}`, "--delete-branch=false"];
}

/** Argumente für `gh pr view <branch>`: die URL des PRs zu einem bestehenden Branch (Konfliktjob). */
export function prUrlOfBranchArgv(branch: string): string[] {
  return ["gh", "pr", "view", branch, "--json", "url"];
}

/** Zustände von `mergeStateStatus`, bei denen GitHub den Merge verweigert oder noch nicht entschieden hat. */
const BLOCKING_STATUSES: readonly string[] = ["BLOCKED", "DRAFT", "UNKNOWN"];

/**
 * Stuft einen PR nach `gh pr view` ein. `conflict` ist gesetzt, wenn Git den Konflikt meldet (`CONFLICTING` oder
 * `DIRTY`); `blocker` nennt andere Gründe, warum der Merge jetzt nicht gelingt (Pflichtprüfungen, Entwurf, unbekannt).
 */
export function classifyPr(view: GhPrView): PrCheck {
  if (view.state === "MERGED") {
    return { prState: "merged", mergeable: null, blocker: "ist bereits gemergt", conflict: false };
  }
  if (view.state === "CLOSED") {
    return { prState: "closed", mergeable: null, blocker: "ist geschlossen", conflict: false };
  }
  const mergeable = view.mergeable === "MERGEABLE" ? true : view.mergeable === "CONFLICTING" ? false : null;
  if (view.mergeable === "CONFLICTING" || view.mergeStateStatus === "DIRTY") {
    return { prState: "conflict", mergeable: false, blocker: "hat einen Merge-Konflikt", conflict: true };
  }
  if (mergeable !== true) {
    return { prState: "open", mergeable, blocker: "ist noch nicht mergebar (GitHub prüft noch)", conflict: false };
  }
  if (BLOCKING_STATUSES.includes(view.mergeStateStatus)) {
    return { prState: "open", mergeable, blocker: `ist durch GitHub blockiert (${view.mergeStateStatus})`, conflict: false };
  }
  return { prState: "open", mergeable, blocker: undefined, conflict: false };
}

/** Ob `gh` eine Antwort geliefert hat, die dem Schema entspricht; sonst der Grund für das Protokoll. */
export function parseGhJson<T extends z.ZodType>(schema: T, stdout: string): z.output<T> | undefined {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}
