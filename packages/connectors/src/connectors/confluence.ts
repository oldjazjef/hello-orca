import type { ConnectorDocument, ConnectorManifest } from "@orca/protocol";
import { z } from "zod";
import { basicAuth, fetchJson, normalizeBaseUrl } from "../http.js";
import { htmlToMarkdown } from "../html.js";
import { listOf, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, HttpStatusError, type RunSummary } from "../types.js";

export const confluenceManifest: ConnectorManifest = {
  id: "confluence",
  name: "Confluence",
  version: "1.0.0",
  description: "Pages of Confluence Cloud (REST API v2). Reads the pages of the given spaces, converts them to Markdown and only re-reads pages that changed.",
  capabilities: ["list", "fetch", "changesSince"],
  webhook: true,
  network: { hostFields: ["baseUrl"], hosts: [] },
  settings: [
    { key: "baseUrl", label: "Confluence address", kind: "url", secret: false, required: true, placeholder: "https://acme.atlassian.net/wiki", description: "The address of your Confluence Cloud site." },
    { key: "email", label: "E-mail of the account", kind: "text", secret: false, required: true },
    { key: "apiToken", label: "API token", kind: "text", secret: true, required: true, description: "Create it at id.atlassian.com → Security → API tokens." },
    { key: "spaceKeys", label: "Space keys", kind: "text", secret: false, required: true, placeholder: "ENG, PROD", description: "Comma separated keys of the spaces to read." },
  ],
};

const Settings = z.object({ baseUrl: z.string().min(1), email: z.string().min(1), apiToken: z.string().min(1), spaceKeys: z.string().min(1) });
const LABELS = { baseUrl: "Confluence address", email: "E-mail of the account", apiToken: "API token", spaceKeys: "Space keys" };

const Spaces = z.object({ results: z.array(z.object({ id: z.string(), key: z.string() })), _links: z.object({ next: z.string().optional() }).optional() });
const PageListItem = z.object({ id: z.string(), title: z.string(), spaceId: z.string(), version: z.object({ createdAt: z.string() }).optional(), _links: z.object({ webui: z.string().optional() }).optional() });
const PageList = z.object({ results: z.array(PageListItem), _links: z.object({ next: z.string().optional() }).optional() });
const PageBody = PageListItem.extend({
  body: z.object({ storage: z.object({ value: z.string() }).optional() }).optional(),
  labels: z.object({ results: z.array(z.object({ name: z.string() })) }).optional(),
});

const PAGE_SIZE = 100;

function apiBase(baseUrl: string): { api: string; web: string; origin: string } {
  const url = normalizeBaseUrl(baseUrl, "Confluence address");
  const web = url.path.endsWith("/wiki") ? url.href : `${url.href}/wiki`;
  return { api: `${web}/api/v2`, web, origin: url.origin };
}

function headers(email: string, token: string): Record<string, string> {
  return { authorization: basicAuth(email, token) };
}

export const confluenceConnector: Connector = {
  manifest: confluenceManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const { api, web } = apiBase(settings.baseUrl);
    const auth = headers(settings.email, settings.apiToken);
    const spaces = await resolveSpaces(ctx, api, auth, listOf(settings.spaceKeys));
    // Pages without their bodies first (cheap), sorted by their last change; then the bodies of the oldest `limit` pages after the cursor.
    const candidates: { id: string; title: string; changed: string; webui: string | undefined }[] = [];
    for (const space of spaces) {
      let url: string | undefined = `${api}/spaces/${space.id}/pages?limit=${String(PAGE_SIZE)}&sort=modified-date`;
      while (url !== undefined) {
        const page: z.output<typeof PageList> = await fetchJson(ctx, url, PageList, { headers: auth });
        for (const item of page.results) {
          const changed = item.version?.createdAt;
          if (changed !== undefined && (ctx.cursor === null || changed > ctx.cursor)) {
            candidates.push({ id: item.id, title: item.title, changed, webui: item._links?.webui });
          }
        }
        url = nextUrl(page._links?.next, web);
      }
    }
    candidates.sort((a, b) => a.changed.localeCompare(b.changed) || a.id.localeCompare(b.id));
    const take = candidates.slice(0, takeLimit(ctx));
    const truncated = candidates.length > take.length;
    let cursor = ctx.cursor;
    for (const candidate of take) {
      const document = await readPage(ctx, api, web, auth, candidate.id);
      if (document !== null) {
        yield document;
      }
      cursor = candidate.changed;
    }
    return { cursor, complete: ctx.cursor === null && !truncated };
  },

  async fetchOne(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const { api, web } = apiBase(settings.baseUrl);
    return readPage(ctx, api, web, headers(settings.email, settings.apiToken), externalId);
  },
};

function nextUrl(next: string | undefined, web: string): string | undefined {
  if (next === undefined) {
    return undefined;
  }
  // `_links.next` is relative to the site root (`/wiki/api/v2/…`).
  const origin = new URL(web).origin;
  return next.startsWith("http") ? next : `${origin}${next}`;
}

async function resolveSpaces(ctx: ConnectorContext, api: string, auth: Record<string, string>, keys: readonly string[]): Promise<{ id: string; key: string }[]> {
  if (keys.length === 0) {
    throw new ConnectorError('Please give at least one space key in "Space keys".');
  }
  const response = await fetchJson(ctx, `${api}/spaces?keys=${encodeURIComponent(keys.join(","))}&limit=${String(PAGE_SIZE)}`, Spaces, { headers: auth });
  const missing = keys.filter((key) => !response.results.some((space) => space.key.toLowerCase() === key.toLowerCase()));
  if (missing.length > 0) {
    throw new ConnectorError(`Space not found or not visible for this account: ${missing.join(", ")}.`);
  }
  return response.results;
}

async function readPage(ctx: ConnectorContext, api: string, web: string, auth: Record<string, string>, id: string): Promise<ConnectorDocument | null> {
  let page: z.output<typeof PageBody>;
  try {
    page = await fetchJson(ctx, `${api}/pages/${encodeURIComponent(id)}?body-format=storage`, PageBody, { headers: auth });
  } catch (error: unknown) {
    if (error instanceof HttpStatusError && error.status === 404) {
      return null;
    }
    throw error;
  }
  const converted = htmlToMarkdown(page.body?.storage?.value ?? "", { baseUrl: web });
  const webui = page._links?.webui;
  return {
    externalId: page.id,
    title: page.title,
    url: webui === undefined ? null : `${web}${webui}`,
    updatedAt: page.version?.createdAt ?? null,
    mime: "text/markdown",
    content: `# ${page.title}\n\n${converted.markdown}`.slice(0, 399_000),
    metadata: { links: converted.links, labels: (page.labels?.results ?? []).map((label) => label.name), requirementHint: false, extra: { spaceId: page.spaceId } },
    deleted: false,
  };
}
