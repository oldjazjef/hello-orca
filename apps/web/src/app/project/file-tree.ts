import type { ProjectFile } from "@orca/protocol";

/** How the files are listed: every file with its full path, or one folder level at a time. */
export type FilesLayout = "flat" | "folders";

export function isFilesLayout(value: unknown): value is FilesLayout {
  return value === "flat" || value === "folders";
}

/** A subfolder in the folder view, summed up over every file below it. */
export interface FolderEntry {
  readonly kind: "folder";
  /** Full path of the folder, e.g. `board/2026-12-16`. */
  readonly path: string;
  /** Last segment, e.g. `2026-12-16`. */
  readonly name: string;
  readonly fileCount: number;
  readonly sizeBytes: number;
  /** Newest `updatedAt` of the files below it. */
  readonly updatedAt: string;
}

export interface FileEntry {
  readonly kind: "file";
  readonly file: ProjectFile;
}

export type FilesEntry = FolderEntry | FileEntry;

/** Normalises a folder path: no leading or trailing slashes; `""` is the top level. */
export function normalizeFolder(folder: string): string {
  return folder.trim().replace(/^\/+|\/+$/g, "");
}

/** Parent of a folder (`""` for a top-level folder and for the top level itself). */
export function parentFolder(folder: string): string {
  const slash = folder.lastIndexOf("/");
  return slash === -1 ? "" : folder.slice(0, slash);
}

/** Breadcrumb of a folder: one entry per segment with the path up to it. */
export function folderCrumbs(folder: string): readonly { readonly name: string; readonly path: string }[] {
  if (folder === "") {
    return [];
  }
  const segments = folder.split("/");
  return segments.map((name, index) => ({ name, path: segments.slice(0, index + 1).join("/") }));
}

/** Files sorted by path (the order of the flat view). */
export function flatEntries(files: readonly ProjectFile[]): readonly FileEntry[] {
  return [...files].sort((a, b) => a.path.localeCompare(b.path)).map((file) => ({ kind: "file", file }));
}

/**
 * One level of the folder view: the direct subfolders of `folder` (sorted by name, with count, size and newest change
 * of everything below them), then the files directly in it (sorted by name).
 */
export function folderEntries(files: readonly ProjectFile[], folder: string): readonly FilesEntry[] {
  const prefix = folder === "" ? "" : `${folder}/`;
  const folders = new Map<string, { fileCount: number; sizeBytes: number; updatedAt: string }>();
  const direct: ProjectFile[] = [];
  for (const file of files) {
    if (!file.path.startsWith(prefix)) {
      continue;
    }
    const rest = file.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash === -1) {
      direct.push(file);
      continue;
    }
    const name = rest.slice(0, slash);
    const summary = folders.get(name);
    if (summary === undefined) {
      folders.set(name, { fileCount: 1, sizeBytes: file.sizeBytes, updatedAt: file.updatedAt });
    } else {
      summary.fileCount += 1;
      summary.sizeBytes += file.sizeBytes;
      if (file.updatedAt > summary.updatedAt) {
        summary.updatedAt = file.updatedAt;
      }
    }
  }
  const folderList: FolderEntry[] = [...folders.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, summary]) => ({ kind: "folder", path: `${prefix}${name}`, name, ...summary }));
  const fileList: FileEntry[] = direct.sort((a, b) => a.path.localeCompare(b.path)).map((file) => ({ kind: "file", file }));
  return [...folderList, ...fileList];
}

/** Whether a folder still exists (has at least one file below it); the top level always exists. */
export function folderExists(files: readonly ProjectFile[], folder: string): boolean {
  return folder === "" || files.some((file) => file.path.startsWith(`${folder}/`));
}
