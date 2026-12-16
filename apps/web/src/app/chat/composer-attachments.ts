import { type ChatFile, MESSAGE_FILES_MAX, type ProjectFile } from "@orca/protocol";
import { t } from "../i18n/i18n";

/** Image types the chat shows as a preview (no SVG: it can contain script). */
const PREVIEW_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Does the chat show this file as an image (instead of a file chip)? */
export function isPreviewImage(mimeType: string): boolean {
  return PREVIEW_TYPES.has(mimeType.split(";")[0]?.trim().toLowerCase() ?? "");
}

/** State of an attachment in the input field before the message is sent. */
export type PendingState = "uploading" | "ready" | "error";

export interface PendingAttachment {
  /** Local identifier (for `track`). */
  readonly key: number;
  readonly name: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  /** Object URL for the image preview; `null` for other files. */
  readonly previewUrl: string | null;
  readonly state: PendingState;
  /** The file in the project files once the upload is done. */
  readonly file: ProjectFile | null;
  readonly error: string | null;
}

/** Two digits with a leading zero. */
function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Name under which a file is uploaded. Images pasted from the clipboard are usually called just "image.png" by the
 * browser; they get a descriptive name with a timestamp.
 */
export function uploadNameOf(file: Pick<File, "name" | "type">, pasted: boolean, now: Date): string {
  const generic = file.name === "" || /^image\.(png|jpe?g|gif|webp)$/i.test(file.name);
  if (!pasted || !generic) {
    return file.name === "" ? "file" : file.name;
  }
  const extension = (file.type.split("/")[1] ?? "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
  const stamp = `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `pasted-${stamp}.${extension}`;
}

/**
 * Files from a paste event. If the clipboard also contains text (e.g. from Word or Excel, which add an image of the
 * selection), the text wins: then empty.
 */
export function pastedFiles(data: { readonly files: ArrayLike<File>; readonly types: readonly string[] } | null): File[] {
  if (data === null || data.files.length === 0 || data.types.includes("text/plain")) {
    return [];
  }
  return Array.from(data.files);
}

/** How many of the new files still fit (at most `MESSAGE_FILES_MAX` per message). */
export function roomFor(current: number, incoming: number): number {
  return Math.max(0, Math.min(incoming, MESSAGE_FILES_MAX - current));
}

/** Readable size ("12 KB", "3.4 MB"). */
export function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${String(Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Short type label for a file chip ("PDF", "DOCX", "File"). */
export function fileKindLabel(file: Pick<ChatFile, "fileName">): string {
  const dot = file.fileName.lastIndexOf(".");
  const extension = dot > 0 ? file.fileName.slice(dot + 1) : "";
  return extension === "" || extension.length > 5 ? t("chat.attachments.fileKind") : extension.toUpperCase();
}
