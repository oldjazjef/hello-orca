import type { ChecksState, MergeMethod, PullRequestState } from "@orca/protocol";
import { z } from "zod";

// Reine Funktionen für Change Sets: Argumentlisten für `gh` (ohne Shell), Auswertung der JSON-Antworten von `gh` und
// die Einstufung eines PRs (mergebar, Konflikt, blockiert). Nichts hier führt etwas aus; das macht `ChangeSetExecutor`.

/**
 * Ein Eintrag von `statusCheckRollup`: ein `CheckRun` (`status`, `conclusion`) oder ein `StatusContext` (`state`).
 * Tolerant: alle Felder sind optional oder `null`, unbekannte Felder und Werte werden nicht erzwungen.
 */
export const GhCheckEntry = z.object({
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  state: z.string().nullish(),
});
export type GhCheckEntry = z.infer<typeof GhCheckEntry>;

/** Antwort von `gh pr view <n> --json state,mergeable,mergeStateStatus,statusCheckRollup`. Unbekannte Werte werden nicht erzwungen. */
export const GhPrView = z.object({
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  mergeStateStatus: z.string(),
  /** Fehlt oder ist `null`, wenn das Repository keine Checks hat (oder `gh` sie nicht liefert). */
  statusCheckRollup: z.array(GhCheckEntry).nullish(),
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
  /** Zusammenfassung der Checks (`none`, wenn es keine gibt). */
  readonly checks: ChecksState;
}

// Alle `gh`-Befehle laufen im Git-Sidecar ohne Checkout; `repo` ist `[HOST/]OWNER/REPO` (`ghRepoOf` in `job-plan.ts`).

/**
 * `[HOST/]OWNER/REPO` für `gh --repo` aus der Adresse eines Pull Requests (`https://github.com/o/r/pull/7`); für github.com
 * ohne Host. `undefined`, wenn die Adresse nicht diese Form hat.
 */
export function ghRepoOfPullRequest(pullRequestUrl: string): string | undefined {
  const match = /^https:\/\/(?<host>[A-Za-z0-9.-]+)\/(?<owner>[A-Za-z0-9._][A-Za-z0-9._-]*)\/(?<repo>[A-Za-z0-9._][A-Za-z0-9._-]*)\/pull\/\d+$/.exec(pullRequestUrl);
  const { host, owner, repo } = match?.groups ?? {};
  if (host === undefined || owner === undefined || repo === undefined) {
    return undefined;
  }
  return host === "github.com" ? `${owner}/${repo}` : `${host}/${owner}/${repo}`;
}

/** Argumente für `gh pr view <n>`; Zustand und Mergeability (FR-CHAT-06). */
export function prViewArgv(repo: string, prNumber: number): string[] {
  return ["gh", "pr", "view", String(prNumber), "--repo", repo, "--json", "state,mergeable,mergeStateStatus,statusCheckRollup"];
}

/** Argumente für `gh pr view <n>` nach dem Merge: Zustand und Merge-Commit. */
export function prMergedViewArgv(repo: string, prNumber: number): string[] {
  return ["gh", "pr", "view", String(prNumber), "--repo", repo, "--json", "state,mergeCommit"];
}

/** Argumente für `gh pr merge <n> --<methode>`; der Branch bleibt erhalten (FR-JOB-05). */
export function prMergeArgv(repo: string, prNumber: number, method: MergeMethod): string[] {
  return ["gh", "pr", "merge", String(prNumber), "--repo", repo, `--${method}`, "--delete-branch=false"];
}

/** Argumente für `gh pr view <branch>`: die URL des PRs zu einem bestehenden Branch (Konfliktjob). */
export function prUrlOfBranchArgv(repo: string, branch: string): string[] {
  return ["gh", "pr", "view", branch, "--repo", repo, "--json", "url"];
}

/** `conclusion` eines `CheckRun`, die als fehlgeschlagen zählen; `neutral`, `skipped` und `success` zählen als in Ordnung. */
const FAILING_CONCLUSIONS: readonly string[] = ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"];
/** `state` eines `StatusContext`, die als fehlgeschlagen zählen. */
const FAILING_STATES: readonly string[] = ["FAILURE", "ERROR"];
/** `state` eines `StatusContext`, der noch läuft. */
const PENDING_STATES: readonly string[] = ["PENDING", "EXPECTED"];

/** Der Stand eines einzelnen Eintrags: `failing`, `pending` oder `passing`. */
function checkEntryState(entry: GhCheckEntry): Exclude<ChecksState, "none"> {
  const conclusion = entry.conclusion?.toUpperCase() ?? "";
  const state = entry.state?.toUpperCase() ?? "";
  if (FAILING_CONCLUSIONS.includes(conclusion) || FAILING_STATES.includes(state)) {
    return "failing";
  }
  if (PENDING_STATES.includes(state)) {
    return "pending";
  }
  // Ein CheckRun ohne Ergebnis läuft noch (QUEUED, IN_PROGRESS, WAITING, PENDING, REQUESTED).
  if (state === "" && conclusion === "" && entry.status?.toUpperCase() !== "COMPLETED") {
    return "pending";
  }
  return "passing";
}

/**
 * Fasst die Einträge von `statusCheckRollup` zusammen: `none` ohne Einträge, `failing`, sobald einer fehlgeschlagen ist
 * (auch wenn andere noch laufen), sonst `pending`, solange einer läuft, sonst `passing`. `neutral` und `skipped` gelten
 * als in Ordnung.
 */
export function summarizeChecks(rollup: readonly GhCheckEntry[] | null | undefined): ChecksState {
  if (rollup === null || rollup === undefined || rollup.length === 0) {
    return "none";
  }
  const states = rollup.map(checkEntryState);
  if (states.includes("failing")) {
    return "failing";
  }
  return states.includes("pending") ? "pending" : "passing";
}

/** Zustände von `mergeStateStatus`, bei denen GitHub den Merge verweigert oder noch nicht entschieden hat. */
const BLOCKING_STATUSES: readonly string[] = ["BLOCKED", "DRAFT", "UNKNOWN"];

/**
 * Stuft einen PR nach `gh pr view` ein. `conflict` ist gesetzt, wenn Git den Konflikt meldet (`CONFLICTING` oder
 * `DIRTY`); `blocker` nennt andere Gründe, warum der Merge jetzt nicht gelingt (Pflichtprüfungen, Entwurf, unbekannt).
 */
export function classifyPr(view: GhPrView): PrCheck {
  const checks = summarizeChecks(view.statusCheckRollup);
  if (view.state === "MERGED") {
    return { prState: "merged", mergeable: null, blocker: "ist bereits gemergt", conflict: false, checks };
  }
  if (view.state === "CLOSED") {
    return { prState: "closed", mergeable: null, blocker: "ist geschlossen", conflict: false, checks };
  }
  const mergeable = view.mergeable === "MERGEABLE" ? true : view.mergeable === "CONFLICTING" ? false : null;
  if (view.mergeable === "CONFLICTING" || view.mergeStateStatus === "DIRTY") {
    return { prState: "conflict", mergeable: false, blocker: "hat einen Merge-Konflikt", conflict: true, checks };
  }
  if (mergeable !== true) {
    return { prState: "open", mergeable, blocker: "ist noch nicht mergebar (GitHub prüft noch)", conflict: false, checks };
  }
  if (BLOCKING_STATUSES.includes(view.mergeStateStatus)) {
    return { prState: "open", mergeable, blocker: `ist durch GitHub blockiert (${view.mergeStateStatus})`, conflict: false, checks };
  }
  return { prState: "open", mergeable, blocker: undefined, conflict: false, checks };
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
