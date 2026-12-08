import { type ChatFile, MESSAGE_FILES_MAX, type ProjectFile } from "@orca/protocol";

/** Bildtypen, die der Chat als Vorschau zeigt (kein SVG: darin kann Skript stecken). */
const PREVIEW_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Zeigt der Chat diese Datei als Bild (statt als Dateichip)? */
export function isPreviewImage(mimeType: string): boolean {
  return PREVIEW_TYPES.has(mimeType.split(";")[0]?.trim().toLowerCase() ?? "");
}

/** Zustand eines Anhangs im Eingabefeld, bevor die Nachricht gesendet ist. */
export type PendingState = "uploading" | "ready" | "error";

export interface PendingAttachment {
  /** Lokale Kennung (für `track`). */
  readonly key: number;
  readonly name: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  /** Objekt-URL für die Bildvorschau; `null` bei anderen Dateien. */
  readonly previewUrl: string | null;
  readonly state: PendingState;
  /** Die Datei in der Ablage, sobald der Upload fertig ist. */
  readonly file: ProjectFile | null;
  readonly error: string | null;
}

/** Zweistellig mit führender Null. */
function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Name, unter dem eine Datei hochgeladen wird. Aus der Zwischenablage eingefügte Bilder heissen im Browser meist nur
 * «image.png»; sie bekommen einen sprechenden Namen mit Zeitstempel.
 */
export function uploadNameOf(file: Pick<File, "name" | "type">, pasted: boolean, now: Date): string {
  const generic = file.name === "" || /^image\.(png|jpe?g|gif|webp)$/i.test(file.name);
  if (!pasted || !generic) {
    return file.name === "" ? "datei" : file.name;
  }
  const extension = (file.type.split("/")[1] ?? "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
  const stamp = `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `eingefuegt-${stamp}.${extension}`;
}

/**
 * Dateien aus einem Einfügen-Ereignis. Enthält die Zwischenablage auch Text (z. B. aus Word oder Excel, die zusätzlich
 * ein Bild des Ausschnitts mitliefern), bleibt es beim Text: dann leer.
 */
export function pastedFiles(data: { readonly files: ArrayLike<File>; readonly types: readonly string[] } | null): File[] {
  if (data === null || data.files.length === 0 || data.types.includes("text/plain")) {
    return [];
  }
  return Array.from(data.files);
}

/** Wie viele der neuen Dateien noch Platz haben (höchstens `MESSAGE_FILES_MAX` je Nachricht). */
export function roomFor(current: number, incoming: number): number {
  return Math.max(0, Math.min(incoming, MESSAGE_FILES_MAX - current));
}

/** Lesbare Grösse («12 KB», «3.4 MB»). */
export function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${String(Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Kurze Typangabe für einen Dateichip («PDF», «DOCX», «Datei»). */
export function fileKindLabel(file: Pick<ChatFile, "fileName">): string {
  const dot = file.fileName.lastIndexOf(".");
  const extension = dot > 0 ? file.fileName.slice(dot + 1) : "";
  return extension === "" || extension.length > 5 ? "Datei" : extension.toUpperCase();
}
