import type { JobUsage } from "@orca/protocol";
import type { UsageDelta } from "./stream-json.js";

// Reine Funktionen der Harness-Plugins im Host: Prüfbefehl, Reparaturrunde, Sitzung des Vorgängers, Schwärzen von
// Geheimnissen und Verbrauch. Nichts hier führt etwas aus; das macht `DockerJobExecutor`.

/**
 * Der Prüfbefehl als Argumentliste: Das Zeitlimit setzt `timeout` (Exit-Code 124), der Befehl selbst läuft in `sh -c`. Der
 * Befehl stammt von Owner und Admins des Projekts und läuft im isolierten Runner.
 */
export function verifyArgv(command: string, timeoutSec: number): string[] {
  return ["timeout", "--kill-after=10", String(timeoutSec), "sh", "-c", command];
}

/** Der Prompt einer Reparaturrunde: Der Prüfbefehl ist rot; der Agent soll die Ursache beheben und committen. */
export function repairPrompt(command: string, output: string, round: number, maxRounds: number): string {
  const tail = output.length > 3500 ? `…${output.slice(-3500)}` : output;
  return [
    `Der Prüfbefehl «${command}» ist fehlgeschlagen (Reparaturrunde ${String(round)} von ${String(maxRounds)}).`,
    "Ausgabe (Ende):",
    "```",
    tail,
    "```",
    "Behebe die Ursache im Code. Ändere den Prüfbefehl nicht, überspring keine Tests und schwäche sie nicht ab. Führe den Befehl selbst aus, um das Ergebnis zu prüfen, und committe deine Änderungen.",
  ].join("\n");
}

/** Das Verzeichnis, unter dem Claude die Sitzungen eines Arbeitsordners ablegt: jedes Zeichen ausser Buchstaben und Ziffern wird zu `-`. */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** Eine Sitzungs-ID, wie Claude sie vergibt (UUID); nur solche gehen in Dateipfade. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,99}$/;

export function isSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

/**
 * Kopiert die Sitzungsdatei des Vorgängers in das Sitzungsverzeichnis des neuen Arbeitsordners, damit `claude --resume` sie
 * dort findet. Gibt «ok» aus, wenn die Datei da ist. Keine Shell-Verkettung mit Benutzerdaten: ID und Pfad sind Argumente.
 */
export function claudeSessionCopyArgv(sessionId: string, cwd: string): string[] {
  if (!isSessionId(sessionId)) {
    return ["false"];
  }
  const script =
    'src=$(ls "$HOME"/.claude/projects/*/"$0".jsonl 2>/dev/null | head -n 1); ' +
    '[ -n "$src" ] || exit 1; ' +
    'dst="$HOME/.claude/projects/$1"; mkdir -p "$dst" && { [ "$src" -ef "$dst/$0.jsonl" ] || cp "$src" "$dst/$0.jsonl"; } && echo ok';
  return ["sh", "-c", script, sessionId, claudeProjectDirName(cwd)];
}

/** Ersetzt geheime Werte in `text` durch `***`. Sehr kurze Werte werden nicht geschwärzt (sie würden den Text zerstören). */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) {
      result = result.split(secret).join("***");
    }
  }
  return result;
}

/** Summiert den Verbrauch aller Läufe eines Jobs (erster Lauf und Reparaturrunden) und merkt sich die letzte Sitzung. */
export class UsageTally {
  private cost: number | undefined;
  private input = 0;
  private output = 0;
  private cache = 0;
  private reported = false;
  private session: string | undefined;

  add(run: { readonly usage: UsageDelta | undefined; readonly sessionId: string | undefined }): void {
    if (run.sessionId !== undefined) {
      this.session = run.sessionId;
    }
    if (run.usage === undefined) {
      return;
    }
    this.reported = true;
    this.input += run.usage.inputTokens;
    this.output += run.usage.outputTokens;
    this.cache += run.usage.cacheTokens;
    if (run.usage.costUsd !== undefined) {
      this.cost = (this.cost ?? 0) + run.usage.costUsd;
    }
  }

  /** Was ins Ergebnis des Jobs gehört: Verbrauch (falls gemeldet) und Sitzung. */
  facts(): { usage?: JobUsage; sessionId?: string } {
    return {
      ...(this.reported ? { usage: { costUsd: this.cost ?? null, inputTokens: this.input, outputTokens: this.output, cacheTokens: this.cache } } : {}),
      ...(this.session === undefined ? {} : { sessionId: this.session }),
    };
  }
}
