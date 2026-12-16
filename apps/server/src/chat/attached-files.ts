import type { ChatFile, ProjectFile } from "@orca/protocol";

/** File in the form an agent needs: path in Files, type and size. */
type AttachedFile = Pick<ChatFile, "path" | "mimeType" | "sizeBytes"> | Pick<ProjectFile, "path" | "mimeType" | "sizeBytes">;

/** Readable size ("12 KB", "3.4 MB"). */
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
 * Hint for agents about attached files: paths in Files and how to read them. Agents (coordinator, Claude,
 * Codex) do not get the bytes in the prompt but fetch them into their container with `read_file`. Empty without files.
 */
export function attachedFilesNote(files: readonly AttachedFile[]): string {
  if (files.length === 0) {
    return "";
  }
  const lines = files.map((file) => `- ${file.path} (${file.mimeType.split(";")[0] ?? file.mimeType}, ${formatBytes(file.sizeBytes)})`);
  return [
    `Attached files (${String(files.length)}), in the project's Files:`,
    ...lines,
    "Fetch them into your container with the tool read_file (path as above) and then read them with your normal tools; you can look at images and PDFs this way. If other agents need them, pass them the path.",
  ].join("\n");
}

/** Text of a message together with the hint about its files, as an agent receives it as a task or answer. */
export function textWithFiles(body: string, files: readonly AttachedFile[]): string {
  const note = attachedFilesNote(files);
  if (note === "") {
    return body;
  }
  return body === "" ? note : `${body}\n\n${note}`;
}
