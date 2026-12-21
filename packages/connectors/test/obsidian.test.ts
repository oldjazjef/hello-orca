import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractWikilinks, obsidianConnector, parseFrontmatter } from "../src/connectors/obsidian.js";
import { collect, context } from "./helpers.js";

let vault: string;

beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), "vault-test-"));
  await mkdir(join(vault, "Projects"), { recursive: true });
  await mkdir(join(vault, ".obsidian"), { recursive: true });
  await writeFile(join(vault, ".obsidian", "app.json"), "{}");
  await writeFile(join(vault, "Home.md"), "---\ntitle: Start here\ntags: [index, \"team\"]\nstatus: draft\naliases:\n  - Home page\n  - Index\n---\n# Heading\nSee [[Projects/Alpha|the alpha project]] and [[Beta#Goals]] and [[Nowhere]]. #inline-tag\n");
  await writeFile(join(vault, "Projects", "Alpha.md"), "# Alpha\nAlpha links to [[Home]].");
  await writeFile(join(vault, "Beta.md"), "No heading here.");
  await writeFile(join(vault, "image.png"), "x");
  await utimes(join(vault, "Home.md"), new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
  await utimes(join(vault, "Projects", "Alpha.md"), new Date("2026-01-02T00:00:00Z"), new Date("2026-01-02T00:00:00Z"));
  await utimes(join(vault, "Beta.md"), new Date("2026-01-03T00:00:00Z"), new Date("2026-01-03T00:00:00Z"));
});

afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe("obsidian connector", () => {
  it("reads markdown files only, with frontmatter, tags and wikilinks resolved to documents", async () => {
    const result = await collect(obsidianConnector, context({ settings: { vaultPath: vault } }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["Home.md", "Projects/Alpha.md", "Beta.md"]);
    const home = result.documents[0];
    expect(home?.title).toBe("Start here");
    expect(home?.metadata.labels).toEqual(["index", "team", "inline-tag"]);
    expect(home?.metadata.extra["status"]).toBe("draft");
    expect(home?.metadata.extra["aliases"]).toBe("Home page, Index");
    expect(home?.metadata.links).toEqual([
      { kind: "wikilink", target: "Projects/Alpha.md", title: "the alpha project" },
      { kind: "wikilink", target: "Beta.md", title: "Beta" },
      { kind: "wikilink", target: "Nowhere", title: "Nowhere" },
    ]);
    expect(home?.content.startsWith("# Heading")).toBe(true);
    expect(home?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(result.documents[1]?.title).toBe("Alpha");
    expect(result.documents[2]?.title).toBe("Beta");
    expect(result.complete).toBe(true);
    expect(result.cursor).toBe("2026-01-03T00:00:00.000Z");
  });

  it("changesSince: only files modified after the cursor; limit; subfolder", async () => {
    const changed = await collect(obsidianConnector, context({ settings: { vaultPath: vault }, cursor: "2026-01-01T12:00:00.000Z" }));
    expect(changed.documents.map((document) => document.externalId)).toEqual(["Projects/Alpha.md", "Beta.md"]);
    expect(changed.complete).toBe(false);
    const limited = await collect(obsidianConnector, context({ settings: { vaultPath: vault }, limit: 1 }));
    expect(limited.documents.length).toBe(1);
    expect(limited.complete).toBe(false);
    const sub = await collect(obsidianConnector, context({ settings: { vaultPath: vault, subfolder: "Projects" } }));
    expect(sub.documents.map((document) => document.externalId)).toEqual(["Projects/Alpha.md"]);
    await expect(collect(obsidianConnector, context({ settings: { vaultPath: vault, subfolder: "../" } }))).rejects.toThrow(/inside the vault/);
  });

  it("needs a vault folder or a git repository and refuses unsafe git addresses", async () => {
    await expect(collect(obsidianConnector, context({ settings: {} }))).rejects.toThrow(/vault folder|git repository/);
    await expect(collect(obsidianConnector, context({ settings: { gitUrl: "ext::sh -c evil" } }))).rejects.toThrow(/https or ssh/);
    await expect(collect(obsidianConnector, context({ settings: { vaultPath: join(vault, "missing") } }))).rejects.toThrow(/cannot be read/);
  });
});

describe("markdown helpers", () => {
  it("parses frontmatter lists and scalars and leaves notes without it alone", () => {
    expect(parseFrontmatter("no frontmatter")).toEqual({ values: {}, tags: [], body: "no frontmatter" });
    const parsed = parseFrontmatter("---\ntags:\n  - a\n  - '#b'\nowner: \"Ada\"\n---\nBody");
    expect(parsed.tags).toEqual(["a", "b"]);
    expect(parsed.values).toEqual({ owner: "Ada" });
    expect(parsed.body).toBe("Body");
  });
  it("extracts distinct wikilinks including embeds, headings and aliases", () => {
    expect(extractWikilinks("[[A]] [[a|alias]] ![[B#H]] [[C|see C]]")).toEqual([
      { target: "A", alias: undefined },
      { target: "B", alias: undefined },
      { target: "C", alias: "see C" },
    ]);
  });
});
