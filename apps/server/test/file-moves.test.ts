import { randomUUID } from "node:crypto";
import { fileReferences, type FileMove, moveInReference, type MoveItem, planMoves, type ProjectReference, type ReferenceSheet, ReferenceSheet as Sheet } from "@orca/protocol";
import { describe, expect, it } from "vitest";

const AT = "2026-12-22T08:00:00.000Z";

function filesOf(...paths: string[]): { id: string; path: string }[] {
  return paths.map((path) => ({ id: randomUUID(), path }));
}

function idOf(files: readonly { id: string; path: string }[], path: string): string {
  return files.find((file) => file.path === path)?.id ?? "";
}

function targets(moves: readonly FileMove[]): string[] {
  return moves.map((move) => `${move.from} → ${move.to}`);
}

describe("planMoves", () => {
  const files = filesOf("a/one.png", "a/deep/two.png", "ab/three.png", "notes.md", "references/mira/reference.json", "references/mira/front.png");

  function plan(...items: MoveItem[]) {
    return planMoves(files, items);
  }

  function problem(...items: MoveItem[]): string | undefined {
    const result = plan(...items);
    return result.ok ? undefined : `${result.problem.code}: ${result.problem.path}`;
  }

  it("moves a folder with everything below it and nothing that only starts with the same letters", () => {
    const result = plan({ kind: "folder", from: "a", to: "archive/a" });
    expect(result.ok && targets(result.moves)).toEqual(["a/one.png → archive/a/one.png", "a/deep/two.png → archive/a/deep/two.png"]);
  });

  it("skips what already is at its target", () => {
    expect(plan({ kind: "file", fileId: idOf(files, "notes.md"), to: "notes.md" })).toEqual({ ok: true, moves: [], rules: [] });
  });

  it("never overwrites or merges and refuses impossible moves", () => {
    const notes = idOf(files, "notes.md");
    expect(problem({ kind: "file", fileId: notes, to: "a/one.png" })).toBe("exists: a/one.png");
    expect(problem({ kind: "file", fileId: notes, to: "a" })).toBe("exists: a");
    expect(problem({ kind: "file", fileId: notes, to: "a/one.png/notes.md" })).toBe("exists: a/one.png");
    expect(problem({ kind: "folder", from: "a", to: "ab" })).toBe("exists: ab");
    expect(problem({ kind: "folder", from: "a", to: "a/b" })).toBe("inside_itself: a");
    expect(problem({ kind: "folder", from: "gone", to: "b" })).toBe("missing: gone");
    expect(problem({ kind: "file", fileId: notes, to: "x" }, { kind: "folder", from: "a", to: "x" })).toBe("exists: x");
    expect(problem({ kind: "folder", from: "a", to: "x" }, { kind: "file", fileId: idOf(files, "a/one.png"), to: "y.png" })).toBe("overlap: a/one.png");
    expect(problem({ kind: "folder", from: "a", to: Array.from({ length: 16 }, () => "d").join("/") })).toMatch(/^invalid_path: /);
  });

  it("lets a reference sheet move only with its folder to another reference folder", () => {
    expect(problem({ kind: "file", fileId: idOf(files, "references/mira/reference.json"), to: "sheet.json" })).toBe("reference_sheet: references/mira/reference.json");
    expect(problem({ kind: "folder", from: "references/mira", to: "art/mira" })).toBe("reference_sheet: references/mira/reference.json");
    expect(problem({ kind: "folder", from: "references/mira", to: "references/Mira Mage" })).toBe("reference_sheet: references/mira/reference.json");
    expect(problem({ kind: "folder", from: "references", to: "refs" })).toBe("reference_sheet: references/mira/reference.json");
    expect(plan({ kind: "folder", from: "references/mira", to: "references/mira-mage" }).ok).toBe(true);
  });
});

describe("moveInReference", () => {
  const files = filesOf("references/mira/reference.json", "references/mira/front.png", "references/mira/poses/run.png", "art/x.png", "art/x.png.bak", "my-art/x.png", "logo.png");

  function moved(fields: Partial<ReferenceSheet>, ...items: MoveItem[]) {
    const plan = planMoves(files, items);
    if (!plan.ok) {
      throw new Error(plan.problem.code);
    }
    return moveInReference({ slug: "mira", sheet: Sheet.parse({ name: "Mira", kind: "character", ...fields }) }, plan, AT, "Eme");
  }

  it("updates paths in all texts, as whole paths only", () => {
    const result = moved(
      {
        description: "See art/x.png, not my-art/x.png or art/x.png.bak.",
        context: "(art/x.png) and https://example.com/art/x.png.",
        traits: ["like `art/x.png`"],
        decisions: [{ at: AT, by: "Eme", decision: "art/x.png is final", reason: "art/x.png fits" }],
        promptTemplate: "Use art/x.png {pose}",
      },
      { kind: "file", fileId: idOf(files, "art/x.png"), to: "final/mira.png" },
    );
    expect(result?.sheet).toMatchObject({
      description: "See final/mira.png, not my-art/x.png or art/x.png.bak.",
      context: "(final/mira.png) and https://example.com/art/x.png.",
      traits: ["like `final/mira.png`"],
      decisions: [{ decision: "final/mira.png is final", reason: "final/mira.png fits" }],
      promptTemplate: "Use final/mira.png {pose}",
      linkedFiles: [],
      history: [{ at: AT, by: "Eme", kind: "note", text: "Moved art/x.png → final/mira.png" }],
    });
  });

  it("follows a renamed folder, but leaves the ordinary word alone", () => {
    const result = moved({ context: "The art in art/x.png and art/ is good art." }, { kind: "folder", from: "art", to: "pictures/art" });
    expect(result?.sheet.context).toBe("The art in pictures/art/x.png and pictures/art/ is good art.");
  });

  it("keeps a file that leaves the folder as a linked file, follows it, and drops the link once it is back", () => {
    const out = moved({ context: "Start from front.png." }, { kind: "file", fileId: idOf(files, "references/mira/front.png"), to: "art/mira-front.png" });
    expect(out?.sheet.linkedFiles).toEqual(["art/mira-front.png"]);
    expect(out?.sheet.context).toBe("Start from art/mira-front.png.");

    expect(moved({ linkedFiles: ["art/x.png"] }, { kind: "folder", from: "art", to: "b" })?.sheet.linkedFiles).toEqual(["b/x.png"]);
    const back = moved({ linkedFiles: ["art/x.png"], context: "art/x.png" }, { kind: "file", fileId: idOf(files, "art/x.png"), to: "references/mira/x.png" });
    expect(back?.sheet).toMatchObject({ linkedFiles: [], context: "references/mira/x.png" });
  });

  it("renames within the folder also in relative paths, and the reference itself", () => {
    const inside = moved({ context: "poses/run.png and references/mira/poses/run.png; no poses." }, { kind: "folder", from: "references/mira/poses", to: "references/mira/stances" });
    expect(inside?.sheet).toMatchObject({ context: "stances/run.png and references/mira/stances/run.png; no poses.", linkedFiles: [] });
    const whole = moved({ context: "references/mira/front.png, front.png" }, { kind: "folder", from: "references/mira", to: "references/mira-mage" });
    expect(whole).toMatchObject({ slug: "mira-mage", sheet: { context: "references/mira-mage/front.png, front.png", linkedFiles: [] } });
  });

  it("does not touch a reference that is not concerned", () => {
    expect(moved({ context: "front.png" }, { kind: "file", fileId: idOf(files, "logo.png"), to: "brand/logo.png" })).toBeUndefined();
  });

  it("keeps a text that would get too long, so that the sheet stays valid", () => {
    const trait = `art/x.png ${"y".repeat(185)}`;
    const result = moved({ traits: [trait] }, { kind: "file", fileId: idOf(files, "art/x.png"), to: `art/${"z".repeat(60)}.png` });
    expect(result?.sheet.traits ?? [trait]).toEqual([trait]);
  });
});

describe("fileReferences", () => {
  it("names files in the folder, linked files and files named in the texts, but not in the history", () => {
    const files = filesOf("references/mira/front.png", "art/linked.png", "art/named.png", "art/old.png", "art/other.png");
    const reference: ProjectReference = {
      slug: "mira",
      sheet: Sheet.parse({ name: "Mira", kind: "character", context: "As in art/named.png.", linkedFiles: ["art/linked.png"], history: [{ at: AT, by: "", kind: "note", text: "art/old.png" }] }),
      problem: null,
      images: [],
      files: [],
      updatedAt: AT,
    };
    expect(fileReferences(files, [reference]).map((use) => files.find((file) => file.id === use.fileId)?.path)).toEqual(["references/mira/front.png", "art/linked.png", "art/named.png"]);
  });
});
