import type { ProjectFile } from "@orca/protocol";
import { flatEntries, folderCrumbs, folderEntries, folderExists, normalizeFolder, parentFolder } from "./file-tree";

function file(path: string, sizeBytes: number, updatedAt: string): ProjectFile {
  return {
    id: path,
    projectId: "p",
    path,
    mimeType: "text/plain",
    sizeBytes,
    sha256: "0".repeat(64),
    updatedBy: { kind: "user", userId: null, name: "Eme" },
    createdAt: updatedAt,
    updatedAt,
  };
}

const FILES = [
  file("board/2026-12-16/b.png", 20, "2026-12-16T10:00:00.000Z"),
  file("board/2026-12-08/a.png", 10, "2026-12-08T10:00:00.000Z"),
  file("board/x.png", 5, "2026-12-01T10:00:00.000Z"),
  file("readme.md", 1, "2026-12-02T10:00:00.000Z"),
];

describe("file tree", () => {
  it("lists folders first with sums, then the files directly in the folder", () => {
    const top = folderEntries(FILES, "");
    expect(top.map((entry) => (entry.kind === "folder" ? `${entry.name}/` : entry.file.path))).toEqual(["board/", "readme.md"]);
    expect(top[0]).toMatchObject({ kind: "folder", path: "board", fileCount: 3, sizeBytes: 35, updatedAt: "2026-12-16T10:00:00.000Z" });

    const board = folderEntries(FILES, "board");
    expect(board.map((entry) => (entry.kind === "folder" ? entry.path : entry.file.path))).toEqual(["board/2026-12-08", "board/2026-12-16", "board/x.png"]);
  });

  it("sorts the flat list by path", () => {
    expect(flatEntries(FILES).map((entry) => entry.file.path)).toEqual(["board/2026-12-08/a.png", "board/2026-12-16/b.png", "board/x.png", "readme.md"]);
  });

  it("handles folder paths", () => {
    expect(normalizeFolder(" /board/ ")).toBe("board");
    expect(parentFolder("board/2026-12-16")).toBe("board");
    expect(parentFolder("board")).toBe("");
    expect(folderCrumbs("board/2026-12-16")).toEqual([
      { name: "board", path: "board" },
      { name: "2026-12-16", path: "board/2026-12-16" },
    ]);
    expect(folderExists(FILES, "board/2026-12-16")).toBe(true);
    expect(folderExists(FILES, "gone")).toBe(false);
    expect(folderExists([], "")).toBe(true);
  });
});
