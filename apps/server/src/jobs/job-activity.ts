import type { JobOutputChunk } from "@orca/protocol";

// Woran ein Job gerade arbeitet: eine kurze, lesbare Zeile aus der Live-Ausgabe des Hosts («Liest README.md»).
// Die Werkzeug-Chunks kommen vom Host als «<Werkzeug> <JSON-Eingabe, evtl. abgeschnitten>»; die Eingabe wird daher nicht
// geparst, sondern einzelne Felder werden mit einem Muster gelesen. Alles bleibt Anzeige, nichts wird ausgeführt.

/** Höchstlänge der Zeile; längere werden mit «…» gekürzt. */
export const MAX_ACTIVITY_LENGTH = 120;

/** Liest ein Zeichenketten-Feld aus (möglicherweise abgeschnittenem) JSON. */
function field(json: string, name: string): string | undefined {
  const match = new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(json);
  const raw = match?.[1];
  if (raw === undefined || raw === "") {
    return undefined;
  }
  return raw.replace(/\\n/g, " ").replace(/\\(.)/g, "$1").trim();
}

/** Nur der Dateiname, damit die Zeile kurz bleibt. */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== "");
  return parts.at(-1) ?? path;
}

function shorten(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > MAX_ACTIVITY_LENGTH ? `${single.slice(0, MAX_ACTIVITY_LENGTH - 1)}…` : single;
}

/** Beschreibt einen Werkzeugaufruf («Read {"file_path":…}») in einem deutschen Satzanfang. */
export function toolActivity(text: string): string {
  const space = text.indexOf(" ");
  const name = space === -1 ? text : text.slice(0, space);
  const input = space === -1 ? "" : text.slice(space + 1);
  const path = field(input, "file_path") ?? field(input, "path") ?? field(input, "notebook_path");
  const orca = /^mcp__orca__(.+)$/.exec(name)?.[1];
  if (orca !== undefined) {
    switch (orca) {
      case "post_message":
        return "Schreibt eine Nachricht";
      case "post_image":
        return "Zeigt ein Bild";
      case "ask_human":
        return "Stellt eine Frage";
      case "read_messages":
        return "Liest den Chatverlauf";
      case "request_job": {
        const target = field(input, "target");
        return target === undefined ? "Beauftragt ein Team" : `Beauftragt @${target}`;
      }
      case "propose_plan":
        return "Schreibt den Plan";
      case "retry_job": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Startet einen Job neu" : `Startet Job #${job} neu`;
      }
      case "release_job": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Gibt einen wartenden Job frei" : `Gibt Job #${job} frei`;
      }
      case "close_job": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Schliesst einen Job" : `Schliesst Job #${job}`;
      }
      case "close_plan": {
        const plan = /"plan"\s*:\s*(\d+)/.exec(input)?.[1];
        return plan === undefined ? "Schliesst einen Plan" : `Schliesst den Plan von #${plan}`;
      }
      case "merge_change_set": {
        const job = /"job"\s*:\s*(\d+)/.exec(input)?.[1];
        return job === undefined ? "Mergt ein Change Set" : `Mergt Change Set #${job}`;
      }
      case "memory_write":
        return "Pflegt das Projektgedächtnis";
      case "list_files":
        return "Schaut in die Ablage";
      case "read_file":
        return path === undefined ? "Holt eine Datei aus der Ablage" : `Holt ${baseName(path)} aus der Ablage`;
      case "write_file":
        return path === undefined ? "Legt eine Datei in der Ablage ab" : `Legt ${baseName(path)} in der Ablage ab`;
      default:
        return `Nutzt ${orca}`;
    }
  }
  if (name.startsWith("mcp__browser__")) {
    return "Prüft im Browser";
  }
  switch (name) {
    case "Read":
    case "NotebookRead":
      return path === undefined ? "Liest Dateien" : `Liest ${baseName(path)}`;
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return path === undefined ? "Bearbeitet Dateien" : `Bearbeitet ${baseName(path)}`;
    case "Write":
      return path === undefined ? "Schreibt eine Datei" : `Schreibt ${baseName(path)}`;
    case "Grep": {
      const pattern = field(input, "pattern");
      return pattern === undefined ? "Durchsucht den Code" : `Sucht «${pattern}»`;
    }
    case "Glob":
    case "LS":
      return "Sieht sich die Dateien an";
    case "Bash": {
      const description = field(input, "description");
      const command = field(input, "command");
      return description ?? (command === undefined ? "Führt einen Befehl aus" : `Führt aus: ${command}`);
    }
    case "WebSearch":
    case "WebFetch":
      return "Recherchiert im Web";
    case "TodoWrite":
      return "Plant die nächsten Schritte";
    case "Task":
    case "Agent":
      return "Arbeitet an einer Teilaufgabe";
    default:
      return `Nutzt ${name}`;
  }
}

/**
 * Die Tätigkeit nach einem Ausgabeblock: der letzte Werkzeugaufruf, sonst «Denkt nach» bei Text bzw. «Startet» beim
 * Sitzungsbeginn. `undefined`, wenn der Block nichts über die Tätigkeit sagt (z. B. nur Fehler oder Laufende).
 */
export function activityOf(chunks: readonly JobOutputChunk[]): string | undefined {
  for (const chunk of [...chunks].reverse()) {
    switch (chunk.kind) {
      case "tool":
        return shorten(toolActivity(chunk.text.trim()));
      case "text":
        if (chunk.text.trim() !== "") {
          return "Denkt nach und formuliert";
        }
        break;
      case "status":
        if (chunk.text === "Sitzung gestartet.") {
          return "Liest sich ein";
        }
        break;
      case "error":
        break;
    }
  }
  return undefined;
}
