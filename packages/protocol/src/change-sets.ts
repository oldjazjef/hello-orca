import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Change Sets und Merge (FR-MERGE-01..05): Zustand, Merge-Reihenfolge, Merge-Methode und Einstellungen des Projekts.
// Das Drahtprotokoll zum Host (mergeChangeSet, refreshChangeSet, prStatus, mergeResult) steht in `host.ts`.

/** Alias eines Repositories (wie `RepositorySpec.alias`). */
const RepositoryAlias = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

/**
 * Zustand eines Change Sets (FR-MERGE-03/04):
 * `open` (wartet auf Freigabe), `approved` (freigegeben), `merging` (Merge läuft im Runner), `merged` (alle gemergt),
 * `partially_merged` (einige gemergt, Rest nicht), `conflict` (Merge-Konflikt, Konfliktjob möglich), `failed` (Merge
 * scheiterte ohne Änderung), `closed` (ein PR wurde geschlossen, ohne Merge).
 */
export const ChangeSetStatus = z.enum(["open", "approved", "merging", "merged", "partially_merged", "conflict", "failed", "closed"]);
export type ChangeSetStatus = z.infer<typeof ChangeSetStatus>;

/** Zustand eines Pull Requests je Repository; `null` im Change Set bedeutet: kein PR (nur Vergleichslink). */
export const PullRequestState = z.enum(["open", "merged", "closed", "conflict", "unknown"]);
export type PullRequestState = z.infer<typeof PullRequestState>;

/** Merge-Methode der Projekteinstellung (`gh pr merge --<methode>`). */
export const MergeMethod = z.enum(["merge", "squash", "rebase"]);
export type MergeMethod = z.infer<typeof MergeMethod>;

export const DEFAULT_MERGE_METHOD: MergeMethod = "squash";

/** Ergebnis eines Merge-Laufs (Host → Server); `merged`, `partially_merged`, `conflict` oder `failed`. */
export const MergeOutcomeStatus = z.enum(["merged", "partially_merged", "conflict", "failed"]);
export type MergeOutcomeStatus = z.infer<typeof MergeOutcomeStatus>;

/** Höchstzahl der Repositories je Projekt, die eine Merge-Reihenfolge festlegen. */
export const MERGE_ORDER_MAX = 100;

/** Merge-Einstellungen eines Projekts (FR-MERGE-04, FR-MERGE-03): Reihenfolge, Methode, ob Mitglieder mergen dürfen und ob hello-orca selbst mergt. */
export const MergeSettings = z.object({
  /** Aliasse in der Reihenfolge, in der gemergt wird; nicht genannte Repositories folgen alphabetisch. */
  mergeOrder: z.array(RepositoryAlias).max(MERGE_ORDER_MAX),
  mergeMethod: MergeMethod,
  /** Erlaubt Mitgliedern, Change Sets ihrer eigenen Jobs freizugeben und zu mergen (Standard: nein). */
  membersMayMerge: z.boolean(),
  /**
   * hello-orca mergt fertige Change Sets selbst, sobald alle PRs mergebar und die Checks grün sind (oder es keine gibt);
   * bei Plänen erst, wenn der Plan abgeschlossen ist. Konflikte und rote Checks meldet hello-orca im Chat (Standard: aus).
   */
  autoMerge: z.boolean(),
});
export type MergeSettings = z.infer<typeof MergeSettings>;

export const UpdateMergeSettingsRequest = MergeSettings.refine((settings) => new Set(settings.mergeOrder).size === settings.mergeOrder.length, {
    error: "Jeder Alias darf in der Merge-Reihenfolge nur einmal vorkommen.",
    path: ["mergeOrder"],
  });
export type UpdateMergeSettingsRequest = z.output<typeof UpdateMergeSettingsRequest>;
export type UpdateMergeSettingsRequestInput = z.input<typeof UpdateMergeSettingsRequest>;

/**
 * Change Set eines Jobs (`GET .../jobs/:jobId` liefert es mit). `canApprove` und `canResolveConflicts` gelten für den
 * anfragenden Benutzer; der Server prüft beim Ausführen erneut.
 */
export const ChangeSet = z.object({
  id: z.uuid(),
  jobId: z.uuid(),
  status: ChangeSetStatus,
  mergeMethod: MergeMethod,
  approvedById: z.uuid().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: IsoTimestamp.nullable(),
  mergedAt: IsoTimestamp.nullable(),
  /** Fehler oder Hinweis zum letzten Merge-Lauf (deutsch). */
  error: z.string().nullable(),
  /** Ob hello-orca das Change Set mergen kann: jedes geänderte Repository hat einen Pull Request (sonst „manuell mergen“). */
  mergeableByOrca: z.boolean(),
  /** Ob der anfragende Benutzer freigeben und mergen darf (FR-MERGE-03); Agents nie. */
  canApprove: z.boolean(),
  /** Ob der anfragende Benutzer einen Konfliktjob starten darf (wie erneut starten, FR-JOB-10). */
  canResolveConflicts: z.boolean(),
  /**
   * Worauf das Change Set wartet bzw. wer entscheidet, als Satz für Menschen: «hello-orca mergt automatisch, sobald der Plan
   * von #35 fertig ist», «Der Koordinator prüft die Freigabe (#52).». `null`, wenn es nichts zu sagen gibt.
   */
  autoMergeNote: z.string().nullable(),
});
export type ChangeSet = z.infer<typeof ChangeSet>;
