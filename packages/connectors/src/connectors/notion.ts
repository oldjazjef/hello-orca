import type { ConnectorDocument, ConnectorManifest, DocumentLink } from "@orca/protocol";
import { z } from "zod";
import { fetchJson } from "../http.js";
import { listOf, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, HttpStatusError, type RunSummary } from "../types.js";

export const notionManifest: ConnectorManifest = {
  id: "notion",
  name: "Notion",
  version: "1.0.0",
  description: "Pages and databases of Notion, with their subpages, converted to Markdown. Uses an internal integration that you connect to the pages.",
  capabilities: ["list", "fetch", "changesSince"],
  webhook: true,
  network: { hostFields: [], hosts: ["api.notion.com"] },
  settings: [
    { key: "token", label: "Integration token", kind: "text", secret: true, required: true, description: "notion.so/my-integrations → new internal integration (read content). Then add the integration to the pages (… → Connections)." },
    { key: "rootIds", label: "Page or database IDs", kind: "textarea", secret: false, required: true, placeholder: "https://www.notion.so/Product-0123456789abcdef0123456789abcdef", description: "IDs or addresses, one per line. Subpages and database pages are read too." },
  ],
};

const Settings = z.object({ token: z.string().min(1), rootIds: z.string().min(1) });
const LABELS = { token: "Integration token", rootIds: "Page or database IDs" };

const API = "https://api.notion.com/v1";
/** At most this many pages are visited in one run. */
const MAX_PAGES = 2000;
const MAX_DEPTH = 8;

const RichText = z.array(
  z.object({
    plain_text: z.string(),
    href: z.string().nullish(),
    annotations: z.object({ bold: z.boolean(), italic: z.boolean(), strikethrough: z.boolean(), code: z.boolean() }).partial().optional(),
  }),
);
const Page = z.object({
  object: z.literal("page"),
  id: z.string(),
  url: z.string().optional(),
  last_edited_time: z.string(),
  archived: z.boolean().optional(),
  properties: z.record(z.string(), z.object({ type: z.string(), title: RichText.optional() })),
});
const Block = z.looseObject({ id: z.string(), type: z.string(), has_children: z.boolean().default(false) });
const BlockList = z.object({ results: z.array(Block), next_cursor: z.string().nullish(), has_more: z.boolean() });
const PageList = z.object({ results: z.array(z.unknown()), next_cursor: z.string().nullish(), has_more: z.boolean() });
const BlockData = z.object({
  rich_text: RichText.optional(),
  caption: RichText.optional(),
  checked: z.boolean().optional(),
  language: z.string().optional(),
  url: z.string().optional(),
  title: z.string().optional(),
  expression: z.string().optional(),
  cells: z.array(RichText).optional(),
});

type Block = z.output<typeof Block>;
type Page = z.output<typeof Page>;

/** The 32 hex digits of an ID or address. */
export function notionId(value: string): string {
  const match = /([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#].*)?$/i.exec(value.trim());
  if (match?.[1] === undefined) {
    throw new ConnectorError(`"${value}" is not a Notion page or database ID.`);
  }
  const hex = match[1].replace(/-/g, "").toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function richText(parts: z.output<typeof RichText> | undefined): string {
  return (parts ?? [])
    .map((part) => {
      let text = part.plain_text;
      if (text.trim() !== "") {
        const style = part.annotations ?? {};
        text = style.code === true ? `\`${text}\`` : text;
        text = style.bold === true ? `**${text}**` : text;
        text = style.italic === true ? `*${text}*` : text;
        text = style.strikethrough === true ? `~~${text}~~` : text;
      }
      return part.href == null ? text : `[${text}](${part.href})`;
    })
    .join("");
}

/** One block as a line of Markdown (without its children); `undefined` for blocks without text. */
export function blockToMarkdown(block: Block): string | undefined {
  const parsed = BlockData.safeParse(block[block.type] ?? {});
  const data = parsed.success ? parsed.data : {};
  const text = richText(data.rich_text);
  switch (block.type) {
    case "paragraph":
    case "toggle":
      return text === "" ? undefined : text;
    case "heading_1":
      return `# ${text}`;
    case "heading_2":
      return `## ${text}`;
    case "heading_3":
      return `### ${text}`;
    case "bulleted_list_item":
      return `- ${text}`;
    case "numbered_list_item":
      return `1. ${text}`;
    case "to_do":
      return `- [${data.checked === true ? "x" : " "}] ${text}`;
    case "quote":
    case "callout":
      return `> ${text}`;
    case "code":
      return `\`\`\`${data.language ?? ""}\n${(data.rich_text ?? []).map((part) => part.plain_text).join("")}\n\`\`\``;
    case "divider":
      return "---";
    case "equation":
      return data.expression === undefined ? undefined : `$$${data.expression}$$`;
    case "table_row":
      return `| ${(data.cells ?? []).map((cell) => richText(cell).replace(/\|/g, "\\|")).join(" | ")} |`;
    case "bookmark":
    case "embed":
    case "link_preview":
      return data.url === undefined ? undefined : `<${data.url}>`;
    case "image":
    case "file":
    case "pdf":
    case "video": {
      const caption = richText(data.caption);
      return caption === "" ? undefined : caption;
    }
    case "child_page":
    case "child_database":
      return data.title === undefined ? undefined : `- [[${data.title}]]`;
    default:
      return text === "" ? undefined : text;
  }
}

function headersOf(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "notion-version": "2022-06-28", "content-type": "application/json" };
}

interface Rendered {
  readonly lines: string[];
  readonly pages: string[];
  readonly databases: string[];
  readonly links: DocumentLink[];
}

/** The blocks below a block or page as Markdown; subpages and databases are collected, not inlined. */
async function renderChildren(ctx: ConnectorContext, headers: Record<string, string>, id: string, depth: number, out: Rendered, indent: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const query = cursor === undefined ? "" : `&start_cursor=${encodeURIComponent(cursor)}`;
    const list: z.output<typeof BlockList> = await fetchJson(ctx, `${API}/blocks/${encodeURIComponent(id)}/children?page_size=100${query}`, BlockList, { headers });
    for (const block of list.results) {
      const line = blockToMarkdown(block);
      if (line !== undefined) {
        out.lines.push(line.replace(/^/gm, indent));
      }
      if (block.type === "child_page") {
        out.pages.push(block.id);
        const title = BlockData.safeParse(block["child_page"]);
        if (title.success && title.data.title !== undefined) {
          out.links.push({ kind: "page", target: title.data.title });
        }
      } else if (block.type === "child_database") {
        out.databases.push(block.id);
      } else if (block.has_children && depth < MAX_DEPTH) {
        const nested = block.type === "bulleted_list_item" || block.type === "numbered_list_item" || block.type === "to_do";
        await renderChildren(ctx, headers, block.id, depth + 1, out, nested ? `${indent}  ` : indent);
      }
    }
    cursor = list.has_more ? (list.next_cursor ?? undefined) : undefined;
  } while (cursor !== undefined);
}

async function databasePages(ctx: ConnectorContext, headers: Record<string, string>, id: string): Promise<Page[]> {
  const pages: Page[] = [];
  let cursor: string | undefined;
  do {
    const list: z.output<typeof PageList> = await fetchJson(ctx, `${API}/databases/${encodeURIComponent(id)}/query`, PageList, {
      method: "POST",
      headers,
      body: JSON.stringify({ page_size: 100, ...(cursor === undefined ? {} : { start_cursor: cursor }) }),
    });
    for (const result of list.results) {
      const page = Page.safeParse(result);
      if (page.success) {
        pages.push(page.data);
      }
    }
    cursor = list.has_more ? (list.next_cursor ?? undefined) : undefined;
  } while (cursor !== undefined && pages.length < MAX_PAGES);
  return pages;
}

/** A page, or `undefined` if the ID is not a page the integration sees. */
async function readPage(ctx: ConnectorContext, headers: Record<string, string>, id: string): Promise<Page | undefined> {
  try {
    return await fetchJson(ctx, `${API}/pages/${encodeURIComponent(id)}`, Page, { headers });
  } catch (error: unknown) {
    if (error instanceof HttpStatusError && (error.status === 404 || error.status === 400)) {
      return undefined;
    }
    throw error;
  }
}

function toDocument(page: Page, rendered: Rendered): ConnectorDocument {
  const title = richText(Object.values(page.properties).find((property) => property.type === "title")?.title).trim() || "Untitled";
  return {
    externalId: page.id,
    title: title.slice(0, 500),
    url: page.url ?? null,
    updatedAt: new Date(page.last_edited_time).toISOString(),
    mime: "text/markdown",
    content: `# ${title}\n\n${rendered.lines.join("\n\n")}`.slice(0, 399_000),
    metadata: { links: rendered.links.slice(0, 500), labels: [], requirementHint: false, extra: {} },
    deleted: false,
  };
}

/**
 * The cursor is the last edit time that was read, plus `|id` when the run was cut off (Notion rounds times to the minute,
 * so several pages share one). Without the ID, pages of that minute are read again; unchanged ones are skipped later.
 */
export function afterCursor(cursor: string | null, changed: string, id: string): boolean {
  if (cursor === null) {
    return true;
  }
  const [time = "", last] = cursor.split("|");
  return changed > time || (changed === time && (last === undefined || id > last));
}

export const notionConnector: Connector = {
  manifest: notionManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const headers = headersOf(settings.token);
    const queue: (Page | string)[] = [];
    for (const root of listOf(settings.rootIds).map(notionId)) {
      const page = await readPage(ctx, headers, root);
      if (page !== undefined) {
        queue.push(page);
        continue;
      }
      try {
        queue.push(...(await databasePages(ctx, headers, root)));
      } catch (error: unknown) {
        if (error instanceof HttpStatusError && (error.status === 404 || error.status === 400)) {
          throw new ConnectorError(`Notion does not show ${root} to this integration. Add the integration to the page (… → Connections).`);
        }
        throw error;
      }
    }
    // Subpages are only found by reading a page's blocks, so every page is rendered and the changed ones are kept.
    const changed: ConnectorDocument[] = [];
    const seen = new Set<string>();
    while (queue.length > 0 && seen.size < MAX_PAGES) {
      const next = queue.shift();
      const page = typeof next === "string" ? await readPage(ctx, headers, next) : next;
      if (page === undefined || page.archived === true || seen.has(page.id)) {
        continue;
      }
      seen.add(page.id);
      const rendered: Rendered = { lines: [], pages: [], databases: [], links: [] };
      await renderChildren(ctx, headers, page.id, 0, rendered, "");
      queue.push(...rendered.pages);
      for (const database of rendered.databases) {
        queue.push(...(await databasePages(ctx, headers, database)));
      }
      const document = toDocument(page, rendered);
      if (afterCursor(ctx.cursor, document.updatedAt ?? "", document.externalId)) {
        changed.push(document);
      }
    }
    changed.sort((a, b) => (a.updatedAt ?? "").localeCompare(b.updatedAt ?? "") || a.externalId.localeCompare(b.externalId));
    const take = changed.slice(0, takeLimit(ctx));
    const truncated = changed.length > take.length || queue.length > 0;
    for (const document of take) {
      yield document;
    }
    const last = take.at(-1);
    const cursor = last === undefined ? ctx.cursor : truncated ? `${last.updatedAt ?? ""}|${last.externalId}` : last.updatedAt;
    return { cursor, complete: ctx.cursor === null && !truncated };
  },

  async fetchOne(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const headers = headersOf(settings.token);
    const page = await readPage(ctx, headers, notionId(externalId));
    if (page === undefined) {
      return null;
    }
    const rendered: Rendered = { lines: [], pages: [], databases: [], links: [] };
    await renderChildren(ctx, headers, page.id, 0, rendered, "");
    return toDocument(page, rendered);
  },
};
