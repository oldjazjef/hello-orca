import { type KnowledgeConfidentiality, type KnowledgeEdgeKind, KnowledgeKind, type KnowledgeSource, type KnowledgeStatus } from "@orca/protocol";

// The Obsidian export (stage 4): one Markdown file per entry with YAML frontmatter and wikilinks, plus an index. Pure.

export interface VaultEntry {
  readonly id: string;
  readonly kind: KnowledgeKind;
  readonly status: KnowledgeStatus;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly confidentiality: KnowledgeConfidentiality;
  readonly scope: string;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sources: readonly Pick<KnowledgeSource, "kind" | "ref" | "url">[];
}

export interface VaultEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: KnowledgeEdgeKind;
}

export interface VaultFile {
  readonly path: string;
  readonly content: string;
  readonly modifiedAt: Date;
}

export const VAULT_FOLDERS: Readonly<Record<KnowledgeKind, string>> = {
  requirement: "Requirements",
  decision: "Decisions",
  rule: "Rules",
  fact: "Facts",
  content: "Content",
  concept: "Concepts",
};

/** Characters that file systems or wikilinks do not allow. */
const UNSAFE = /[\\/:*?"<>|#^[\]\p{Cc}]+/gu;
const NAME_MAX = 80;

/** A file name (without `.md`) from a title; never empty, never hidden. */
export function vaultName(title: string): string {
  const cleaned = title.replace(UNSAFE, " ").replace(/\s+/g, " ").trim().replace(/^\.+|[. ]+$/g, "");
  return Array.from(cleaned).slice(0, NAME_MAX).join("").replace(/[. ]+$/, "") || "Entry";
}

/** Names unique over the whole vault (wikilinks go by name), compared without case. */
function uniqueNames(entries: readonly VaultEntry[]): Map<string, string> {
  const taken = new Set(["index"]);
  const names = new Map<string, string>();
  for (const entry of entries) {
    const base = vaultName(entry.title);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      name = `${base} (${String(n)})`;
    }
    taken.add(name.toLowerCase());
    names.set(entry.id, name);
  }
  return names;
}

/** A YAML scalar or flow list; JSON strings are valid YAML. */
const yaml = (value: string | readonly string[] | null): string => JSON.stringify(value);

function frontmatter(entry: VaultEntry): string {
  const lines = [
    "---",
    `id: ${yaml(entry.id)}`,
    `kind: ${entry.kind}`,
    `status: ${entry.status}`,
    `scope: ${entry.scope}`,
    `tags: ${yaml(entry.tags.map((tag) => tag.replace(/\s+/g, "-")))}`,
    `confidentiality: ${entry.confidentiality}`,
    `created: ${yaml(entry.createdAt)}`,
    `updated: ${yaml(entry.updatedAt)}`,
    ...(entry.validFrom === null ? [] : [`valid_from: ${yaml(entry.validFrom)}`]),
    ...(entry.validUntil === null ? [] : [`valid_until: ${yaml(entry.validUntil)}`]),
    entry.sources.length === 0 ? "sources: []" : "sources:",
    ...entry.sources.map((source) => `  - ${yaml(`${source.kind}: ${source.url ?? source.ref}`)}`),
    "---",
  ];
  return lines.join("\n");
}

const label = (kind: KnowledgeEdgeKind): string => kind.replace(/_/g, " ");

export function buildVault(entries: readonly VaultEntry[], edges: readonly VaultEdge[], title: string, exportedAt: Date): VaultFile[] {
  const ordered = [...entries].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const names = uniqueNames(ordered);
  const files: VaultFile[] = ordered.map((entry) => {
    const relations = edges.flatMap((edge) => {
      const outgoing = edge.from === entry.id;
      const other = names.get(outgoing ? edge.to : edge.from);
      if ((!outgoing && edge.to !== entry.id) || other === undefined) {
        return [];
      }
      return [outgoing ? `- ${label(edge.kind)} → [[${other}]]` : `- ← ${label(edge.kind)} from [[${other}]]`];
    });
    const parts = [frontmatter(entry), `# ${entry.title}`, entry.body.trim(), relations.length === 0 ? "" : `## Relations\n\n${relations.sort().join("\n")}`];
    return {
      path: `${VAULT_FOLDERS[entry.kind]}/${names.get(entry.id) ?? entry.id}.md`,
      content: `${parts.filter((part) => part !== "").join("\n\n")}\n`,
      modifiedAt: new Date(entry.updatedAt),
    };
  });
  const sections = KnowledgeKind.options.flatMap((kind) => {
    const of = ordered.filter((entry) => entry.kind === kind);
    if (of.length === 0) {
      return [];
    }
    const items = of.map((entry) => `- [[${names.get(entry.id) ?? entry.id}]]${entry.status === "approved" ? "" : ` (${entry.status})`}`);
    return [`## ${VAULT_FOLDERS[kind]}\n\n${items.join("\n")}`];
  });
  const index = [`# ${title}`, `Exported from hello-orca on ${exportedAt.toISOString().slice(0, 10)}. ${String(ordered.length)} entries.`, ...sections].join("\n\n");
  return [{ path: "index.md", content: `${index}\n`, modifiedAt: exportedAt }, ...files];
}
