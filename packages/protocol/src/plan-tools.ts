import { z } from "zod";
import { MESSAGE_MAX_LENGTH } from "./chat.js";
import { HANDLE_PATTERN, RepositoryAlias } from "./workspaces.js";

// Werkzeuge des Koordinators und `request_job` (FR-KOOR-03, FR-MCP-04). Diese Datei hängt nur von Zod und den
// Grundtypen ab, damit `agent.ts` sie einbinden kann, ohne dass ein Importzyklus über `host.ts` entsteht.

/** Höchstzahl Teilaufgaben eines Plans. */
export const PLAN_MAX_TASKS = 20;
/** Höchstzahl Aufträge, die ein Job per `request_job` stellen darf (FR-MCP-04). */
export const REQUEST_JOB_MAX_PER_JOB = 10;
/** Höchsttiefe einer Kette von `request_job`-Aufträgen: ein Auftrag der Tiefe 3 darf keinen weiteren stellen. */
export const REQUEST_JOB_MAX_DEPTH = 3;

/** Höchstlänge des Titels einer Teilaufgabe bzw. eines Auftrags. */
export const TASK_TITLE_MAX_LENGTH = 80;

/**
 * Auftragstext mit Titel als erster Zeile, so wie er gespeichert und dem Agent gegeben wird. Ohne Titel, wenn der Auftrag
 * schon mit ihm beginnt oder zusammen zu lang wäre.
 */
export function instructionWithTitle(task: { readonly title?: string | undefined; readonly instruction: string }): string {
  const title = task.title?.trim() ?? "";
  const combined = `${title}\n\n${task.instruction}`;
  if (title === "" || task.instruction.startsWith(title) || combined.length > MESSAGE_MAX_LENGTH) {
    return task.instruction;
  }
  return combined;
}

/** Schlüssel einer Teilaufgabe im Plan (z. B. `asset`, `code`): wie ein Handle, eindeutig je Plan. */
export const PLAN_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const PlanTaskKey = z.string().regex(PLAN_KEY_PATTERN, {
  error: "Ein Schlüssel besteht aus Kleinbuchstaben, Ziffern und Bindestrichen, höchstens 32 Zeichen.",
});
export type PlanTaskKey = z.infer<typeof PlanTaskKey>;

/** Eine Teilaufgabe, wie der Koordinator sie vorschlägt (und wie sie vor der Freigabe bearbeitet wird). */
export const PlanTaskInput = z.object({
  key: PlanTaskKey,
  /** Handle eines Teams oder Agents des Projekts (Team: erster Agent des Teams). */
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Ungültiges Handle." }),
  /** Kurzer Titel für Menschen (z. B. «Konflikt in PR 116 lösen»); hello-orca stellt ihn als erste Zeile vor den Auftrag. */
  title: z.string().trim().max(TASK_TITLE_MAX_LENGTH, { error: `Der Titel hat höchstens ${String(TASK_TITLE_MAX_LENGTH)} Zeichen.` }).optional(),
  instruction: z
    .string()
    .trim()
    .min(1, { error: "Der Auftrag ist leer." })
    .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` }),
  /** Repositories der Teilaufgabe; leer = die Repositories des Agents bzw. alle des Projekts. */
  repositories: z.array(RepositoryAlias).max(50).default([]),
  /** Schlüssel der Teilaufgaben, die zuerst erfolgreich sein müssen (FR-JOB-12). */
  dependsOn: z.array(PlanTaskKey).max(PLAN_MAX_TASKS).default([]),
});
export type PlanTaskInput = z.output<typeof PlanTaskInput>;
export type PlanTaskInputRaw = z.input<typeof PlanTaskInput>;

/** Ein Problem im Aufbau eines Plans; `undefined`, wenn er in Ordnung ist. Meldung auf Deutsch. */
export function planGraphProblem(tasks: readonly Pick<PlanTaskInput, "key" | "dependsOn">[]): string | undefined {
  const keys = new Set<string>();
  for (const task of tasks) {
    if (keys.has(task.key)) {
      return `Der Schlüssel «${task.key}» kommt im Plan mehrfach vor.`;
    }
    keys.add(task.key);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.key) {
        return `Die Teilaufgabe «${task.key}» kann nicht von sich selbst abhängen.`;
      }
      if (!keys.has(dependency)) {
        return `Die Teilaufgabe «${task.key}» hängt von «${dependency}» ab, das es im Plan nicht gibt.`;
      }
    }
  }
  // Kahn: Übrig bleiben die Aufgaben auf einem Zyklus.
  const remaining = new Map(tasks.map((task) => [task.key, new Set(task.dependsOn)]));
  let progress = true;
  while (progress) {
    progress = false;
    for (const [key, dependencies] of remaining) {
      if (dependencies.size === 0) {
        remaining.delete(key);
        for (const other of remaining.values()) {
          other.delete(key);
        }
        progress = true;
      }
    }
  }
  const cyclic = [...remaining.keys()][0];
  return cyclic === undefined ? undefined : `Die Abhängigkeiten des Plans haben einen Zyklus (betroffen ist «${cyclic}»).`;
}

/** Ein Plan mit Zusammenfassung und 1..20 Teilaufgaben; Schlüssel eindeutig, Abhängigkeiten ohne Zyklus (FR-KOOR-03). */
export const ProposePlanInput = z
  .object({
    summary: z
      .string()
      .trim()
      .min(1, { error: "Die Zusammenfassung ist leer." })
      .max(2000, { error: "Höchstens 2000 Zeichen erlaubt." }),
    tasks: z
      .array(PlanTaskInput)
      .min(1, { error: "Ein Plan braucht mindestens eine Teilaufgabe." })
      .max(PLAN_MAX_TASKS, { error: `Höchstens ${String(PLAN_MAX_TASKS)} Teilaufgaben erlaubt.` }),
  })
  .superRefine((plan, context) => {
    const problem = planGraphProblem(plan.tasks);
    if (problem !== undefined) {
      context.addIssue({ code: "custom", message: problem, path: ["tasks"] });
    }
  });
export type ProposePlanInput = z.output<typeof ProposePlanInput>;

/** Ergebnis von `propose_plan`: der gespeicherte Plan und sein Zustand nach dem Vorschlag. */
export const ProposePlanResult = z.object({
  tool: z.literal("propose_plan"),
  planId: z.uuid(),
  /** `proposed`: wartet auf Freigabe; `executing`: ohne Freigabepflicht sofort gestartet. */
  status: z.enum(["proposed", "executing"]),
});
export type ProposePlanResult = z.infer<typeof ProposePlanResult>;

/** Eingabe von `request_job` (FR-MCP-04): ein Auftrag an ein anderes Team bzw. einen anderen Agent. */
export const RequestJobInput = z.object({
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Ungültiges Handle." }),
  /** Kurzer Titel für Menschen (z. B. «Konflikt in PR 116 lösen»); hello-orca stellt ihn als erste Zeile vor den Auftrag. */
  title: z.string().trim().max(TASK_TITLE_MAX_LENGTH, { error: `Der Titel hat höchstens ${String(TASK_TITLE_MAX_LENGTH)} Zeichen.` }).optional(),
  instruction: z
    .string()
    .trim()
    .min(1, { error: "Der Auftrag ist leer." })
    .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` }),
  repositories: z.array(RepositoryAlias).max(50).optional(),
  /** Der neue Auftrag startet erst, wenn der auftraggebende Job erfolgreich war. */
  dependsOnCurrent: z.boolean().default(false),
});
export type RequestJobInput = z.output<typeof RequestJobInput>;

/** Ergebnis von `request_job`: der neue Job. */
export const RequestJobResult = z.object({
  tool: z.literal("request_job"),
  jobId: z.uuid(),
  jobNumber: z.number().int().min(1),
});
export type RequestJobResult = z.infer<typeof RequestJobResult>;

/**
 * Höchstzahl automatischer Reparaturversuche je fehlgeschlagener Aufgabe: So oft startet der Koordinator nach einem
 * Fehlschlag von sich aus eine Fehleranalyse bzw. per `retry_job` einen neuen Versuch. Danach fragt er einen Menschen.
 */
export const RECOVERY_MAX_ATTEMPTS = 2;

/** Eingabe von `retry_job`: der Koordinator startet einen fehlgeschlagenen Job neu, optional mit angepasstem Auftrag. */
export const RetryJobInput = z.object({
  /** Nummer des fehlgeschlagenen oder abgebrochenen Jobs (ohne #). */
  job: z.number().int().min(1),
  /** Neuer Auftrag; ohne Angabe gilt der ursprüngliche. Er ersetzt den alten Auftrag ganz. */
  instruction: z
    .string()
    .trim()
    .min(1, { error: "Der Auftrag ist leer." })
    .max(MESSAGE_MAX_LENGTH, { error: `Höchstens ${String(MESSAGE_MAX_LENGTH)} Zeichen erlaubt.` })
    .optional(),
  /** Anderes Ziel (Handle eines Teams oder Agents); ohne Angabe derselbe Agent. */
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Ungültiges Handle." }).optional(),
});
export type RetryJobInput = z.output<typeof RetryJobInput>;

/** Ergebnis von `retry_job`: der neue Versuch. */
export const RetryJobResult = z.object({
  tool: z.literal("retry_job"),
  jobId: z.uuid(),
  jobNumber: z.number().int().min(1),
});
export type RetryJobResult = z.infer<typeof RetryJobResult>;

/**
 * Eingabe von `release_job`: Ein wartender Job hängt an einem fehlgeschlagenen Vorgänger, dessen Arbeit inzwischen ein
 * anderer Job erledigt hat (oder die nicht mehr nötig ist). Der Koordinator löst die Abhängigkeit und stellt sie optional
 * auf den anderen Job um; der wartende Job wird dann wieder eingeplant und baut auf dessen Branch auf.
 */
export const ReleaseJobInput = z.object({
  /** Nummer des wartenden Jobs (ohne #). */
  job: z.number().int().min(1),
  /** Nummer des Vorgängers, auf den er nicht mehr warten soll; ohne Angabe alle fehlgeschlagenen und abgebrochenen. */
  from: z.number().int().min(1).optional(),
  /** Nummer des Jobs, der die Arbeit stattdessen erledigt hat bzw. erledigt; der wartende Job baut auf ihm auf. */
  replaceWith: z.number().int().min(1).optional(),
});
export type ReleaseJobInput = z.output<typeof ReleaseJobInput>;

/** Ergebnis von `release_job`: die Vorgänger, auf die der Job jetzt noch wartet. */
export const ReleaseJobResult = z.object({
  tool: z.literal("release_job"),
  jobNumber: z.number().int().min(1),
  waitingFor: z.array(z.number().int().min(1)),
});
export type ReleaseJobResult = z.infer<typeof ReleaseJobResult>;

/** Begründung beim Schliessen: ein Satz für Menschen, z. B. «Durch #27 ersetzt (PR #112 gemergt).» */
const CloseReason = z.string().trim().min(1, { error: "Die Begründung ist leer." }).max(500, { error: "Höchstens 500 Zeichen erlaubt." });

/**
 * Eingabe von `close_job`: Der Koordinator schliesst einen Job, dessen Arbeit erledigt, ersetzt oder nicht mehr nötig
 * ist, ohne ihn neu zu starten. Ein laufender oder wartender Job wird abgebrochen; ein fehlgeschlagener, abgebrochener
 * oder erfolgreicher Job mit offenem Change Set (z. B. Konflikt) gilt danach als erledigt. Wer auf ihn wartet, wartet
 * weiter: dafür `release_job` oder ebenfalls `close_job`.
 */
export const CloseJobInput = z.object({
  /** Nummer des Jobs (ohne #). */
  job: z.number().int().min(1),
  reason: CloseReason,
});
export type CloseJobInput = z.output<typeof CloseJobInput>;

/** Ergebnis von `close_job`. */
export const CloseJobResult = z.object({
  tool: z.literal("close_job"),
  jobNumber: z.number().int().min(1),
  /** Der Job lief noch oder wartete und wurde dafür abgebrochen. */
  cancelled: z.boolean(),
  /** Wartende Jobs, die auf diesen Job warten und darum weiter blockiert sind. */
  blockedJobs: z.array(z.number().int().min(1)),
});
export type CloseJobResult = z.infer<typeof CloseJobResult>;

/**
 * Eingabe von `close_plan`: Der Koordinator schliesst einen Plan, dessen Arbeit auf anderem Weg erledigt oder überholt
 * ist (z. B. ein Plan auf «fehlgeschlagen», obwohl alle Teile anders erledigt sind). Teilaufgaben, die noch laufen oder
 * warten, werden abgebrochen; fehlgeschlagene Teilaufgaben gelten als erledigt. Ein noch nicht freigegebener Plan gilt
 * als abgelehnt.
 */
export const ClosePlanInput = z.object({
  /** Nummer des Koordinator-Jobs, der den Plan vorgeschlagen hat (ohne #), wie im Projektstand. */
  plan: z.number().int().min(1),
  reason: CloseReason,
});
export type ClosePlanInput = z.output<typeof ClosePlanInput>;

/** Ergebnis von `close_plan`: die Teilaufgaben-Jobs, die dabei geschlossen wurden. */
export const ClosePlanResult = z.object({
  tool: z.literal("close_plan"),
  plan: z.number().int().min(1),
  closedJobs: z.array(z.number().int().min(1)),
});
export type ClosePlanResult = z.infer<typeof ClosePlanResult>;

/**
 * Eingabe von `merge_change_set`: Der Koordinator gibt das offene Change Set eines Jobs frei und lässt es mergen. Nur
 * erlaubt, wenn die Projekt-Einstellungen das decken («Automatisch mergen» an) oder ein Mensch, der freigeben darf, den
 * Koordinator-Lauf ausgelöst hat. Konflikte, rote Checks und laufende Merges lehnt der Server ab.
 */
export const MergeChangeSetInput = z.object({
  /** Nummer des Jobs, dessen Change Set gemergt wird (ohne #). */
  job: z.number().int().min(1),
  /** Ein Satz für Menschen, warum gemergt wird (erscheint im Thread des Jobs). */
  reason: z.string().trim().min(1, { error: "Die Begründung ist leer." }).max(500, { error: "Höchstens 500 Zeichen erlaubt." }),
});
export type MergeChangeSetInput = z.output<typeof MergeChangeSetInput>;

/** Ergebnis von `merge_change_set`: der Merge ist gestartet; das Ergebnis meldet hello-orca im Thread des Jobs. */
export const MergeChangeSetResult = z.object({
  tool: z.literal("merge_change_set"),
  jobNumber: z.number().int().min(1),
});
export type MergeChangeSetResult = z.infer<typeof MergeChangeSetResult>;
