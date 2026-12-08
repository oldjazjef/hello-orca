import type { ChecksState, JobStatus, PlanStatus, PullRequestState } from "@orca/protocol";
import { tail } from "../jobs/job-recovery.js";
import { type AutoMergeMember, autoMergeDecision } from "./change-set-rules.js";

// Freigabe über den Koordinator: Braucht ein fertiges Change Set eine Entscheidung (bereit zur Freigabe ohne Auto-Merge,
// oder Auto-Merge blockiert), geht die Anfrage nicht als stiller Knopf ins Job-Panel, sondern an den Koordinator. Ein
// Koordinator-Lauf «Freigabe» (`reviewsJobId`) schaut sich das Change Set an und mergt selbst per `merge_change_set`,
// wenn die Projekt-Einstellungen das decken, sonst fragt er im Hauptchat gezielt nach. Hier stehen die reinen Regeln und
// Texte, damit sie ohne Datenbank testbar sind.

/** Warum der Koordinator gefragt wird. */
export type ReviewTrigger =
  /** Ohne Auto-Merge: alle PRs sind offen und mergebar, ein Mensch müsste freigeben. */
  | { readonly kind: "ready" }
  /** Mit Auto-Merge: hello-orca mergt nach den Regeln nicht selbst; `reason` ist der Grund als Satzende. */
  | { readonly kind: "blocked"; readonly reason: string };

/** Ein Repository des Change Sets, wie der Koordinator es sieht. */
export interface ReviewRepository {
  readonly alias: string;
  readonly branch: string;
  readonly commitCount: number;
  readonly pullRequestUrl: string | null;
  readonly prState: PullRequestState | null;
  readonly mergeable: boolean | null;
  readonly checks: ChecksState | null;
}

/** Eine Teilaufgabe des Plans, zu dem der Job gehört. */
export interface ReviewPlanTask {
  readonly key: string;
  readonly number: number | null;
  readonly status: JobStatus | null;
}

/** Der Plan, zu dem der Job gehört; Nummer ist die des Koordinator-Laufs, der ihn vorgeschlagen hat. */
export interface ReviewPlan {
  readonly coordinatorNumber: number;
  readonly status: PlanStatus;
  readonly tasks: readonly ReviewPlanTask[];
}

/** Alles, was der Freigabe-Lauf über das Change Set wissen muss. */
export interface ReviewFacts {
  readonly number: number;
  readonly agentHandle: string;
  readonly instruction: string;
  /** Handle des Menschen, der den Job ausgelöst hat; `null`, wenn unbekannt. */
  readonly creatorHandle: string | null;
  readonly trigger: ReviewTrigger;
  /** Projekt-Einstellung «Automatisch mergen»: nur dann darf der Koordinator von sich aus mergen. */
  readonly autoMerge: boolean;
  readonly mergeMethod: string;
  readonly repositories: readonly ReviewRepository[];
  readonly plan: ReviewPlan | undefined;
}

/** Erste Nachricht im Hauptchat: Der Koordinator kündigt an, dass er die Freigabe übernimmt. */
export function reviewRootText(facts: Pick<ReviewFacts, "number" | "agentHandle" | "trigger" | "creatorHandle">): string {
  const subject = `Change Set #${String(facts.number)} von ${facts.agentHandle}`;
  if (facts.trigger.kind === "ready") {
    const who = facts.creatorHandle === null ? "" : `@${facts.creatorHandle} `;
    return `${who}${subject} ist bereit zur Freigabe. Ich schaue es mir an und melde mich hier mit einer Empfehlung.`;
  }
  return `${subject} wird nicht automatisch gemergt: ${facts.trigger.reason}. Ich schaue es mir an und merge selbst oder frage hier nach.`;
}

function prLine(repository: ReviewRepository): string {
  const pr = repository.pullRequestUrl ?? "kein Pull Request";
  const mergeable = repository.mergeable === null ? "Mergeability unbekannt" : repository.mergeable ? "mergebar" : "nicht mergebar";
  const checks = repository.checks === null ? "Checks unbekannt" : `Checks ${repository.checks}`;
  return `- ${repository.alias}: Branch ${repository.branch}, ${String(repository.commitCount)} Commit(s), ${pr}, PR ${repository.prState ?? "-"}, ${mergeable}, ${checks}`;
}

/** Der Auftrag des Freigabe-Laufs: Anlass, PRs, Plan und ursprünglicher Auftrag des Jobs. */
export function reviewInstruction(facts: ReviewFacts): string {
  const number = String(facts.number);
  const lines = [
    facts.trigger.kind === "ready"
      ? `Change Set #${number} (@${facts.agentHandle}) ist fertig und bereit zur Freigabe. «Automatisch mergen» ist in diesem Projekt aus.`
      : `Change Set #${number} (@${facts.agentHandle}) wird nicht automatisch gemergt: ${facts.trigger.reason}. «Automatisch mergen» ist in diesem Projekt an.`,
    facts.autoMerge
      ? `Du darfst #${number} selbst mit mcp__orca__merge_change_set mergen, wenn nichts dagegen spricht.`
      : `Du darfst #${number} nicht selbst mergen: Ein Mensch muss freigeben. Gib eine Empfehlung und frage gezielt.`,
    `Merge-Methode: ${facts.mergeMethod}.`,
    "",
    "Pull Requests:",
    ...facts.repositories.map(prLine),
  ];
  if (facts.plan !== undefined) {
    lines.push("", `Der Job gehört zum Plan von #${String(facts.plan.coordinatorNumber)} (Status: ${facts.plan.status}). Teilaufgaben:`);
    for (const task of facts.plan.tasks) {
      lines.push(`- ${task.key}: ${task.number === null ? "noch kein Job" : `Job #${String(task.number)}`}, ${task.status ?? "wartet"}`);
    }
  }
  lines.push("", `Ursprünglicher Auftrag von #${number}:`, tail(facts.instruction, 2000));
  return lines.join("\n");
}

/** Anleitung für den Freigabe-Lauf (Team-Prompt des Koordinators). */
export function reviewTeamPrompt(): string {
  return [
    "Du bist der Koordinator dieses Projekts. Ein fertiges Change Set (Pull Request) braucht eine Entscheidung: mergen oder einen Menschen fragen. Du änderst keine Dateien, committest nichts und schlägst keinen Plan vor.",
    "",
    "Vorgehen:",
    "1. Rufe als Allererstes mcp__orca__post_message mit einem kurzen Satz auf, was du prüfst.",
    "2. Schau dir die Änderungen an (git fetch, git diff origin/main...origin/<branch> im Repository) und den Stand im Auftrag. Mit mcp__orca__read_messages kannst du den Chat lesen.",
    "3. Entscheide:",
    "   - Darfst du laut Auftrag selbst mergen, ist die Arbeit vollständig, sind die PRs mergebar und keine Checks rot: mcp__orca__merge_change_set mit job und einem Satz in reason. Ist ein Plan fehlgeschlagen, merge nur, wenn dieser Schritt für sich fertig ist und nichts kaputt macht.",
    "   - Wartet der Job auf etwas, das gleich von selbst kommt (laufende Checks, ein neuer Versuch eines Plan-Schritts auf demselben Branch), merge nicht und sag, worauf es wartet.",
    "   - Sonst (keine Merge-Erlaubnis, Konflikt, rote Checks, Zweifel am Inhalt): nichts mergen, sondern den Menschen fragen.",
    "",
    "Deine letzte Nachricht erscheint im Hauptchat direkt für den Menschen, darunter steht der Knopf «Freigeben und mergen». Schreib höchstens drei kurze Sätze: was das Change Set enthält, ob du gemergt hast, und wenn nicht, eine klare Frage mit den Möglichkeiten (z. B. «Mergen? Klick auf Freigeben und mergen oder antworte mit ja.»).",
    "Fehlt dir das Werkzeug merge_change_set, frage den Menschen.",
  ].join("\n");
}

/** Meldung im Hauptchat, wenn der Freigabe-Lauf selbst fehlschlägt. */
export function reviewFailedText(reviewNumber: number, jobNumber: number): string {
  return `Die Freigabe-Prüfung #${String(reviewNumber)} für Change Set #${String(jobNumber)} ist fehlgeschlagen. Bitte schau dir #${String(jobNumber)} an und gib es mit «Freigeben und mergen» frei.`;
}

/** Ein Freigabe-Lauf, der das Change Set gerade beurteilt oder beurteilt hat. */
export interface ReviewRun {
  readonly number: number;
  readonly status: JobStatus;
}

/** Was die Anzeige im Change Set braucht. */
export interface AutoMergeNoteFacts {
  readonly autoMerge: boolean;
  readonly status: string;
  readonly members: readonly AutoMergeMember[];
  readonly plan: Pick<ReviewPlan, "coordinatorNumber" | "status"> | undefined;
  readonly notice: string | null;
  readonly review: ReviewRun | undefined;
}

/**
 * Ein Satz im Change Set, worauf es wartet bzw. wer entscheidet: «hello-orca mergt automatisch, sobald der Plan von #35 fertig
 * ist», «Der Koordinator prüft die Freigabe (#52)». `null`, wenn es nichts zu sagen gibt (nicht offen, kein Auto-Merge
 * und keine Prüfung).
 */
export function autoMergeNote(facts: AutoMergeNoteFacts): string | null {
  if (facts.status !== "open" && facts.status !== "conflict") {
    return null;
  }
  if (facts.review !== undefined) {
    const active = facts.review.status === "queued" || facts.review.status === "assigned" || facts.review.status === "running" || facts.review.status === "waiting_for_input";
    if (active) {
      return `Der Koordinator prüft die Freigabe (#${String(facts.review.number)}).`;
    }
    if (facts.review.status === "succeeded") {
      return `Der Koordinator hat sich die Freigabe angesehen (#${String(facts.review.number)}); seine Empfehlung steht im Hauptchat.`;
    }
  }
  if (!facts.autoMerge || facts.status !== "open") {
    return null;
  }
  if (facts.notice !== null) {
    return `Nicht automatisch gemergt: ${facts.notice}.`;
  }
  const decision = autoMergeDecision(facts.members, facts.plan?.status ?? null);
  switch (decision.kind) {
    case "merge":
      return "hello-orca mergt automatisch.";
    case "wait":
      return decision.until === "plan" && facts.plan !== undefined
        ? `hello-orca mergt automatisch, sobald der Plan von #${String(facts.plan.coordinatorNumber)} fertig ist.`
        : `hello-orca mergt automatisch, sobald es weitergeht: ${decision.reason}.`;
    case "blocked":
      return `Nicht automatisch gemergt: ${decision.reason}.`;
  }
}
