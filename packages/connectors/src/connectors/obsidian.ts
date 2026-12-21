import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, relative, sep } from "node:path";
import type { ConnectorDocument, ConnectorManifest, DocumentLink } from "@orca/protocol";
import { isValidGitUrl } from "@orca/protocol";
import { z } from "zod";
import { basicAuth } from "../http.js";
import { OptionalText, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, type RunSummary } from "../types.js";

export const obsidianManifest: ConnectorManifest = {
  id: "obsidian",
  name: "Obsidian vault",
  version: "1.0.0",
  description: "Markdown notes of an Obsidian vault: a folder on the host (mounted read-only into the container) or a git repository. Frontmatter becomes metadata and [[wikilinks]] become document links.",
  capabilities: ["list", "fetch", "changesSince"],
  webhook: false,
  network: { hostFields: ["gitUrl"], hosts: [] },
  settings: [
    { key: "vaultPath", label: "Vault folder on the host", kind: "path", secret: false, required: false, placeholder: "/home/me/Notes", description: "Absolute path on the host the source runs on. The host owner must allow the folder (connectorRoots)." },
    { key: "gitUrl", label: "or git repository", kind: "url", secret: false, required: false, placeholder: "https://github.com/me/vault.git" },
    { key: "gitBranch", label: "Branch", kind: "text", secret: false, required: false },
    { key: "gitToken", label: "Access token for the repository", kind: "text", secret: true, required: false, description: "Optional, for private https repositories." },
    { key: "subfolder", label: "Only this folder of the vault", kind: "text", secret: false, required: false, placeholder: "Projects" },
  ],
};

const Settings = z.object({ vaultPath: OptionalText, gitUrl: OptionalText, gitBranch: OptionalText, gitToken: OptionalText, subfolder: OptionalText });
const LABELS = { vaultPath: "Vault folder on the host", gitUrl: "git repository", gitBranch: "Branch", gitToken: "Access token", subfolder: "Only this folder" };

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface Frontmatter {
  readonly values: Record<string, string>;
  readonly tags: string[];
  readonly body: string;
}

/** Splits `---` frontmatter (a small YAML subset: `key: value`, `key: [a, b]`, `- item` lists) from the note's text. */
export function parseFrontmatter(text: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (match === null) {
    return { values: {}, tags: [], body: text };
  }
  const values: Record<string, string> = {};
  let listKey: string | undefined;
  const lists = new Map<string, string[]>();
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line);
    if (item !== null && listKey !== undefined) {
      lists.get(listKey)?.push(unquote(item[1] ?? ""));
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (pair === null) {
      continue;
    }
    const key = (pair[1] ?? "").toLowerCase();
    const value = (pair[2] ?? "").trim();
    if (value === "") {
      listKey = key;
      lists.set(key, []);
    } else if (value.startsWith("[") && value.endsWith("]")) {
      listKey = undefined;
      lists.set(key, value.slice(1, -1).split(",").map(unquote).filter((entry) => entry !== ""));
    } else {
      listKey = undefined;
      values[key] = unquote(value);
    }
  }
  for (const [key, items] of lists) {
    if (items.length > 0 && key !== "tags") {
      values[key] = items.join(", ");
    }
  }
  const rawTags = lists.get("tags") ?? (values["tags"] === undefined ? [] : values["tags"].split(/[,\s]+/));
  delete values["tags"];
  return { values, tags: rawTags.map((tag) => tag.replace(/^#/, "").trim()).filter((tag) => tag !== ""), body: text.slice(match[0].length) };
}

function unquote(value: string): string {
  const trimmed = value.trim();
  return /^(["']).*\1$/.test(trimmed) ? trimmed.slice(1, -1) : trimmed;
}

/** `[[Target]]`, `[[Target|alias]]`, `[[Target#Heading]]` and embeds `![[Target]]`: the distinct targets in order. */
export function extractWikilinks(text: string): { target: string; alias: string | undefined }[] {
  const result: { target: string; alias: string | undefined }[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g)) {
    const target = (match[1] ?? "").trim();
    if (target !== "" && !seen.has(target.toLowerCase())) {
      seen.add(target.toLowerCase());
      result.push({ target, alias: match[2]?.trim() === "" ? undefined : match[2]?.trim() });
    }
  }
  return result;
}

interface VaultFile {
  readonly path: string;
  readonly externalId: string;
  readonly mtime: Date;
}

async function walk(root: string, folder: string, files: VaultFile[]): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      await walk(root, path, files);
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const info = await stat(path);
      if (info.size <= MAX_FILE_BYTES) {
        files.push({ path, externalId: relative(root, path).split(sep).join(posix.sep), mtime: info.mtime });
      }
    }
  }
}

/** Reads the notes of a vault folder; exported so tests can drive it with a temporary folder. */
export async function* readVault(root: string, subfolder: string | undefined, cursor: string | null, limit: number): AsyncGenerator<ConnectorDocument, RunSummary> {
  const start = subfolder === undefined ? root : join(root, subfolder);
  if (relative(root, start).startsWith("..")) {
    throw new ConnectorError('"Only this folder" must be inside the vault.');
  }
  const all: VaultFile[] = [];
  try {
    await walk(root, start, all);
  } catch {
    throw new ConnectorError("The vault folder cannot be read. Check the path and that the host owner allowed it.");
  }
  all.sort((a, b) => a.mtime.getTime() - b.mtime.getTime() || a.externalId.localeCompare(b.externalId));
  // Names for resolving [[wikilinks]]: file name without extension (and the path without extension), case-insensitive.
  const byName = new Map<string, string>();
  for (const file of all) {
    const withoutExt = file.externalId.replace(/\.md$/i, "");
    byName.set(withoutExt.toLowerCase(), file.externalId);
    const base = posix.basename(withoutExt).toLowerCase();
    if (!byName.has(base)) {
      byName.set(base, file.externalId);
    }
  }
  const since = cursor === null ? undefined : new Date(cursor);
  const fresh = all.filter((file) => since === undefined || file.mtime.getTime() > since.getTime());
  const take = fresh.slice(0, limit);
  let newest = cursor;
  for (const file of take) {
    const text = await readFile(file.path, "utf8");
    const frontmatter = parseFrontmatter(text);
    const heading = /^#\s+(.+)$/m.exec(frontmatter.body)?.[1]?.trim();
    const name = posix.basename(file.externalId).replace(/\.md$/i, "");
    const title = frontmatter.values["title"] ?? heading ?? name;
    const links: DocumentLink[] = extractWikilinks(frontmatter.body).map((link) => {
      const resolved = byName.get(link.target.toLowerCase()) ?? byName.get(posix.basename(link.target).toLowerCase());
      return { kind: "wikilink", target: resolved ?? link.target, title: link.alias ?? link.target };
    });
    const inlineTags = [...frontmatter.body.matchAll(/(?:^|\s)#([A-Za-z][\w/-]{1,40})\b/g)].map((match) => match[1] ?? "");
    const labels = [...new Set([...frontmatter.tags, ...inlineTags])].slice(0, 50);
    const iso = file.mtime.toISOString();
    newest = newest === null || iso > newest ? iso : newest;
    yield {
      externalId: file.externalId,
      title: title.slice(0, 500),
      url: null,
      updatedAt: iso,
      mime: "text/markdown",
      content: frontmatter.body.trim().slice(0, 399_000),
      metadata: { links: links.slice(0, 500), labels, requirementHint: false, extra: Object.fromEntries(Object.entries(frontmatter.values).slice(0, 30).map(([key, value]) => [key.slice(0, 60), value.slice(0, 2000)])) },
      deleted: false,
    };
  }
  return { cursor: newest, complete: cursor === null && fresh.length <= take.length };
}

function execGit(args: readonly string[], env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { env, timeout: 5 * 60_000, signal, maxBuffer: 1024 * 1024 }, (error, _stdout, stderr) => {
      if (error === null) {
        resolve();
      } else {
        reject(new ConnectorError(`git could not clone the repository: ${stderr.trim().split("\n").pop() ?? error.message}`.replace(/https?:\/\/[^@\s]+@/g, "https://")));
      }
    });
  });
}

export const obsidianConnector: Connector = {
  manifest: obsidianManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const limit = takeLimit(ctx);
    if (settings.vaultPath !== undefined) {
      return yield* readVault(settings.vaultPath, settings.subfolder, ctx.cursor, limit);
    }
    if (settings.gitUrl === undefined) {
      throw new ConnectorError('Please give either the "Vault folder on the host" or a "git repository".');
    }
    if (!isValidGitUrl(settings.gitUrl)) {
      throw new ConnectorError('The "git repository" must be an https or ssh address.');
    }
    const directory = await mkdtemp(join(tmpdir(), "orca-vault-"));
    try {
      const header = settings.gitToken === undefined ? [] : ["-c", `http.extraHeader=Authorization: ${basicAuth("x-access-token", settings.gitToken)}`];
      await execGit([...header, "clone", "--depth", "1", ...(settings.gitBranch === undefined ? [] : ["--branch", settings.gitBranch]), "--", settings.gitUrl, directory], { ...process.env, GIT_TERMINAL_PROMPT: "0" }, ctx.signal);
      // A fresh clone has new modification times for every file, so the cursor cannot narrow it: the server skips unchanged notes by their hash.
      const summary = yield* readVault(directory, settings.subfolder, null, limit);
      return { cursor: null, complete: summary.complete };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },

  async fetchOne(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null> {
    const settings = parseSettings(ctx, Settings, LABELS);
    if (settings.vaultPath === undefined || externalId.includes("..")) {
      return null;
    }
    for await (const document of readVault(settings.vaultPath, undefined, null, 100_000)) {
      if (document.externalId === externalId) {
        return document;
      }
    }
    return null;
  },
};
