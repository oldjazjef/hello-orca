import { RECOVERY_MAX_ATTEMPTS } from "@orca/protocol";
import { type TeamOverview } from "../plans/coordinator.js";

// Fehlerbehandlung durch den Koordinator: Schlägt ein Job fehl, auf den andere Jobs oder ein Plan warten, startet der
// Server einen Koordinator-Lauf («Fehleranalyse»). Er schaut sich die Ursache an und startet den Job per `retry_job` neu,
// mit angepasstem Auftrag oder an ein anderes Team. Höchstens `RECOVERY_MAX_ATTEMPTS` Mal je Aufgabe; danach fragt hello-orca
// einen Menschen. Hier stehen die reinen Regeln und Texte, damit sie ohne Datenbank testbar sind.

/** Höchstlänge von Fehlermeldung und letzter Ausgabe im Auftrag der Fehleranalyse. */
const EXCERPT_MAX_LENGTH = 3000;

/** Was die Entscheidung über eine Fehleranalyse braucht. */
export interface RecoveryCandidate {
  readonly status: string;
  readonly coordinator: boolean;
  readonly error: string | null;
  /** Wie oft die Aufgabe schon neu versucht wurde (Länge der Kette über `retryOfJobId`). */
  readonly attempts: number;
  /** Gehört der Job zu einem laufenden Plan oder warten Jobs auf ihn? */
  readonly awaited: boolean;
  /** Läuft schon eine Fehleranalyse für diesen Job? */
  readonly recovering: boolean;
}

/** `start`: Fehleranalyse starten; `give_up`: Grenze erreicht, Mensch fragen; `skip`: nichts tun. */
export type RecoveryDecision = "start" | "give_up" | "skip";

/**
 * Ob der Koordinator sich um einen beendeten Job kümmert. Nur fehlgeschlagene (nicht abgebrochene) gewöhnliche Jobs, auf
 * die etwas wartet. Ein Nutzungslimit behebt kein neuer Versuch; die Meldung dazu steht schon im Chat.
 */
export function recoveryDecision(candidate: RecoveryCandidate): RecoveryDecision {
  if (candidate.status !== "failed" || candidate.coordinator || !candidate.awaited || candidate.recovering) {
    return "skip";
  }
  if (/nutzungslimit/i.test(candidate.error ?? "")) {
    return "skip";
  }
  return candidate.attempts >= RECOVERY_MAX_ATTEMPTS ? "give_up" : "start";
}

/** Kürzt einen langen Text auf sein Ende (bei Ausgaben steht das Wichtige meist zuletzt). */
export function tail(text: string, max: number = EXCERPT_MAX_LENGTH): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `…${trimmed.slice(trimmed.length - max + 1)}` : trimmed;
}

/** Der fehlgeschlagene Job, wie die Fehleranalyse ihn sieht. */
export interface FailedJobFacts {
  readonly number: number;
  readonly agentHandle: string;
  readonly instruction: string;
  readonly error: string | null;
  readonly lastOutput: string | undefined;
  /** Schlüssel der Plan-Teilaufgabe, sofern der Job zu einem Plan gehört. */
  readonly planTaskKey: string | undefined;
  /** Nummern der Jobs, die auf ihn warten. */
  readonly waitingJobNumbers: readonly number[];
  /** Der wievielte Reparaturversuch das ist (ab 1). */
  readonly attempt: number;
}

/** Erste Nachricht im Hauptchat: der Koordinator kündigt an, dass er sich kümmert. */
export function recoveryRootText(facts: Pick<FailedJobFacts, "number" | "agentHandle" | "planTaskKey">): string {
  const step = facts.planTaskKey === undefined ? "" : `, Plan-Schritt ${facts.planTaskKey}`;
  return `Job #${String(facts.number)} (@${facts.agentHandle}${step}) ist fehlgeschlagen. Ich schaue mir die Ursache an und kümmere mich darum, damit es weitergeht.`;
}

/** Meldung im Hauptchat, wenn die automatischen Versuche aufgebraucht sind. */
export function giveUpText(facts: Pick<FailedJobFacts, "number" | "agentHandle" | "waitingJobNumbers">): string {
  const waiting =
    facts.waitingJobNumbers.length === 0 ? "" : ` Darauf warten: ${facts.waitingJobNumbers.map((number) => `#${String(number)}`).join(", ")}.`;
  return `Job #${String(facts.number)} (@${facts.agentHandle}) ist auch nach ${String(RECOVERY_MAX_ATTEMPTS)} automatischen Reparaturversuchen fehlgeschlagen. Bitte schau ihn dir an und starte ihn mit «Erneut versuchen» oder einem angepassten Auftrag neu.${waiting}`;
}

/** Meldung im Hauptchat, wenn die Fehleranalyse selbst fehlschlägt (z. B. kein Runner, Zeitlimit). */
export function recoveryFailedText(recoveryNumber: number, failedNumber: number): string {
  return `Die Fehleranalyse #${String(recoveryNumber)} für Job #${String(failedNumber)} ist selbst fehlgeschlagen. Bitte schau dir #${String(failedNumber)} an und starte ihn mit «Erneut versuchen» oder einem angepassten Auftrag neu.`;
}

/** Der Auftrag der Fehleranalyse: Fehler, letzte Ausgabe, ursprünglicher Auftrag und wer wartet. */
export function recoveryInstruction(facts: FailedJobFacts): string {
  const lines = [
    `Job #${String(facts.number)} (@${facts.agentHandle}${facts.planTaskKey === undefined ? "" : `, Plan-Schritt ${facts.planTaskKey}`}) ist fehlgeschlagen. Kümmere dich darum, dass es weitergeht.`,
    `Das ist Reparaturversuch ${String(facts.attempt)} von höchstens ${String(RECOVERY_MAX_ATTEMPTS)}.`,
  ];
  if (facts.waitingJobNumbers.length > 0) {
    lines.push(`Auf diesen Job warten: ${facts.waitingJobNumbers.map((number) => `#${String(number)}`).join(", ")}.`);
  }
  lines.push("", "Fehlermeldung:", tail(facts.error ?? "(keine Fehlermeldung)"));
  if (facts.lastOutput !== undefined && facts.lastOutput.trim() !== "") {
    lines.push("", "Letzte Ausgabe des Agents:", tail(facts.lastOutput));
  }
  lines.push("", "Ursprünglicher Auftrag des Jobs:", tail(facts.instruction));
  return lines.join("\n");
}

/** Anleitung für die Fehleranalyse (Team-Prompt des Koordinator-Laufs): Vorgehen, Werkzeug, Teams. */
export function recoveryTeamPrompt(teams: readonly TeamOverview[], failedJobNumber: number): string {
  const lines = [
    "Du bist der Koordinator dieses Projekts und kümmerst dich um einen fehlgeschlagenen Job, damit der Plan bzw. die wartenden Jobs weiterlaufen. Du änderst keine Dateien und committest nichts. Schlage keinen Plan vor.",
    "",
    "Vorgehen:",
    "1. Rufe als Allererstes mcp__orca__post_message mit einem kurzen Satz auf, was du tust.",
    "2. Finde die Ursache: Fehlermeldung und letzte Ausgabe stehen im Auftrag. Du darfst die Repositories lesen und mit mcp__orca__read_messages den Chat lesen.",
    `3. Handle selbst mit mcp__orca__retry_job (job: ${String(failedJobNumber)}), höchstens ein Aufruf:`,
    "   - Vorübergehender Fehler (Zeitlimit, Netzwerk, abgebrochene Verbindung, Runner neu gestartet): ohne instruction neu starten.",
    "   - Lag es am Auftrag (unklar, zu groß, falscher Ansatz, Test schlägt fehl, Merge-Konflikt mit Vorgängern): neu starten mit instruction, einem vollständigen, angepassten Auftrag, der die Ursache nennt und den Weg vorgibt.",
    "   - Passt ein anderes Team besser: zusätzlich target angeben.",
    "   - Hat ein anderer Job die Arbeit inzwischen erledigt: kein neuer Versuch, sondern mcp__orca__release_job für jeden wartenden Job (from: der fehlgeschlagene Job, replaceWith: der andere Job). Danach schliesst du den fehlgeschlagenen Job mit mcp__orca__close_job (job, reason: wodurch er erledigt ist).",
    "4. Lässt sich der Fehler nicht ohne einen Menschen beheben (fehlende Zugangsdaten oder Rechte, Nutzungslimit, eine Entscheidung ist nötig), starte nichts neu.",
    "",
    "Deine letzte Nachricht erscheint im Chat: ein bis zwei Sätze, was die Ursache war und was du getan hast; im Fall 4, was ein Mensch tun muss.",
    "",
    "Teams und Agents für target:",
  ];
  for (const overview of teams) {
    const agents = overview.agents.map((agent) => `@${agent.handle}`).join(", ");
    lines.push(`- Team ${overview.team.name} (@${overview.team.handle})${agents === "" ? "" : `: ${agents}`}${overview.team.task === "" ? "" : ` – ${overview.team.task}`}`);
  }
  return lines.join("\n");
}

/** Ein Job, in dessen Thread ein Mensch schreibt, während der Job nicht läuft. */
export interface ThreadJobFacts {
  readonly number: number;
  readonly attempt: number;
  readonly agentHandle: string;
  readonly status: string;
  readonly queueReason: string | null;
  readonly error: string | null;
  readonly instruction: string;
  /** Direkte Vorgänger mit Status. */
  readonly predecessors: readonly { readonly number: number; readonly status: string }[];
  /** Die letzten Nachrichten des Threads, älteste zuerst («Autor: Text»). */
  readonly recentMessages: readonly string[];
}

/** Erste Nachricht des Koordinators im Thread eines Jobs, wenn dort ein Mensch schreibt. */
export function threadReplyRootText(number: number): string {
  return `Der Koordinator schaut sich Job #${String(number)} und deine Nachricht an.`;
}

/** Der Auftrag des Koordinators: die Nachricht des Menschen und der Stand des Jobs. */
export function threadReplyInstruction(message: string, facts: ThreadJobFacts): string {
  const lines = [
    `Ein Mensch schreibt im Thread von Job #${String(facts.number)} (@${facts.agentHandle}${facts.attempt > 1 ? `, Versuch ${String(facts.attempt)}` : ""}):`,
    message,
    "",
    `Stand von #${String(facts.number)}: ${facts.status}${facts.queueReason === null ? "" : ` (${facts.queueReason})`}.`,
  ];
  if (facts.error !== null && facts.error !== "") {
    lines.push(`Fehler: ${tail(facts.error, 1500)}`);
  }
  if (facts.predecessors.length > 0) {
    lines.push(`Vorgänger: ${facts.predecessors.map((row) => `#${String(row.number)} (${row.status})`).join(", ")}.`);
  }
  lines.push("", "Auftrag des Jobs:", tail(facts.instruction, 1500));
  if (facts.recentMessages.length > 0) {
    lines.push("", "Letzte Nachrichten im Thread:", ...facts.recentMessages.map((entry) => `- ${tail(entry, 500)}`));
  }
  return lines.join("\n");
}

/** Anleitung für den Koordinator, der im Thread eines Jobs antwortet und Hänger selbst löst. */
export function threadReplyTeamPrompt(teams: readonly TeamOverview[]): string {
  const lines = [
    "Du bist der Koordinator dieses Projekts. Ein Mensch hat im Thread eines Jobs geschrieben, der gerade nicht läuft. Du antwortest dort. Du änderst keine Dateien und schlägst keinen Plan vor.",
    "",
    "Vorgehen:",
    "1. Beantworte Fragen zum Stand kurz und konkret (Stand, Grund, was als Nächstes passiert).",
    "2. Hängt der Job, löse es selbst, statt nur zu berichten:",
    "   - Wartet er auf einen fehlgeschlagenen Vorgänger, dessen Arbeit ein anderer Job erledigt hat (z. B. «#19 wurde durch #31 behoben»): mcp__orca__release_job mit job, from (der fehlgeschlagene Vorgänger) und replaceWith (der Job, der es behoben hat).",
    "   - Ist der Vorgänger nicht mehr nötig: mcp__orca__release_job mit job und from, ohne replaceWith.",
    "   - Ist ein Job fehlgeschlagen und soll neu laufen: mcp__orca__retry_job (job, optional ein angepasster Auftrag in instruction). Der neue Versuch behält die Nummer.",
    "   - Ist die Arbeit eines Jobs erledigt, durch einen anderen Job ersetzt oder nicht mehr nötig (fehlgeschlagen, Konflikt, wartet auf einen überholten Vorgänger): nicht neu starten, sondern mcp__orca__close_job mit job und reason (ein Satz, wodurch erledigt). Ist ein ganzer Plan überholt: mcp__orca__close_plan (plan: Nummer des Koordinator-Jobs des Plans).",
    "3. Ist unklar, was der Mensch will, oder braucht es eine Entscheidung, frage in deiner Antwort kurz nach und ändere nichts.",
    "",
    "Deine letzte Nachricht erscheint im Thread: ein bis drei Sätze, was der Stand ist und was du getan hast.",
    "",
    "Teams und Agents:",
  ];
  for (const overview of teams) {
    const agents = overview.agents.map((agent) => `@${agent.handle}`).join(", ");
    lines.push(`- Team ${overview.team.name} (@${overview.team.handle})${agents === "" ? "" : `: ${agents}`}`);
  }
  return lines.join("\n");
}
