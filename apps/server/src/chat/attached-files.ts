import type { ChatFile, ProjectFile } from "@orca/protocol";

/** Datei in der Form, die ein Agent braucht: Pfad in der Ablage, Typ und Grösse. */
type AttachedFile = Pick<ChatFile, "path" | "mimeType" | "sizeBytes"> | Pick<ProjectFile, "path" | "mimeType" | "sizeBytes">;

/** Lesbare Grösse («12 KB», «3.4 MB»). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} Byte`;
  }
  if (bytes < 1024 * 1024) {
    return `${String(Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Hinweis für Agents auf angehängte Dateien: Pfade in der Ablage und wie sie zu lesen sind. Agents (Koordinator, Claude,
 * Codex) bekommen die Bytes nicht im Prompt, sondern holen sie mit `read_file` in ihren Container. Leer ohne Dateien.
 */
export function attachedFilesNote(files: readonly AttachedFile[]): string {
  if (files.length === 0) {
    return "";
  }
  const lines = files.map((file) => `- ${file.path} (${file.mimeType.split(";")[0] ?? file.mimeType}, ${formatBytes(file.sizeBytes)})`);
  return [
    `Angehängte Dateien (${String(files.length)}), in der Ablage des Projekts:`,
    ...lines,
    "Hol sie mit dem Werkzeug read_file (path wie oben) in deinen Container und lies sie dann mit deinen normalen Werkzeugen; Bilder und PDFs kannst du so ansehen. Brauchen andere Agents sie, gib ihnen den Pfad weiter.",
  ].join("\n");
}

/** Text einer Nachricht samt Hinweis auf ihre Dateien, so wie ein Agent ihn als Auftrag oder Antwort bekommt. */
export function textWithFiles(body: string, files: readonly AttachedFile[]): string {
  const note = attachedFilesNote(files);
  if (note === "") {
    return body;
  }
  return body === "" ? note : `${body}\n\n${note}`;
}
