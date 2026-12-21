import type { ConnectorDocument, ConnectorManifest } from "@orca/protocol";
import { z } from "zod";
import { FILE_MAX_BYTES, fileToText, isReadableFile } from "../files.js";
import { htmlToMarkdown } from "../html.js";
import { fetchBytes, fetchJson } from "../http.js";
import { listOf, OptionalText, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, HttpStatusError, type RunSummary } from "../types.js";

export const sharepointManifest: ConnectorManifest = {
  id: "sharepoint",
  name: "SharePoint",
  version: "1.0.0",
  description: "Files (Word, Markdown, text, HTML) and site pages of SharePoint and OneDrive through Microsoft Graph, with an app registration of your tenant.",
  capabilities: ["list", "fetch", "changesSince"],
  webhook: true,
  network: { hostFields: [], hosts: ["graph.microsoft.com", "login.microsoftonline.com", "*.sharepoint.com"] },
  settings: [
    { key: "tenantId", label: "Tenant ID", kind: "text", secret: false, required: true, placeholder: "00000000-0000-0000-0000-000000000000", description: "Directory (tenant) ID from Microsoft Entra." },
    { key: "clientId", label: "Client ID", kind: "text", secret: false, required: true, description: "Application (client) ID of an app registration with the application permission Sites.Read.All (or Sites.Selected)." },
    { key: "clientSecret", label: "Client secret", kind: "text", secret: true, required: true },
    { key: "siteUrls", label: "Site addresses", kind: "textarea", secret: false, required: false, placeholder: "https://acme.sharepoint.com/sites/product", description: "One per line. All document libraries of these sites are read." },
    { key: "driveIds", label: "Drive IDs", kind: "textarea", secret: false, required: false, description: "Single document libraries or OneDrive drives, one per line." },
    { key: "includePages", label: "Read site pages too", kind: "boolean", secret: false, required: false, default: true },
  ],
};

const Settings = z.object({
  tenantId: z.string().trim().regex(/^[A-Za-z0-9.-]+$/, { error: "Not a tenant ID." }),
  clientId: z.string().trim().min(1),
  clientSecret: z.string().min(1),
  siteUrls: OptionalText,
  driveIds: OptionalText,
  includePages: z.boolean().default(true),
});
const LABELS = { tenantId: "Tenant ID", clientId: "Client ID", clientSecret: "Client secret", siteUrls: "Site addresses", driveIds: "Drive IDs", includePages: "Read site pages too" };

const GRAPH = "https://graph.microsoft.com/v1.0";
const Token = z.object({ access_token: z.string() });
const Site = z.object({ id: z.string() });
const Drives = z.object({ value: z.array(z.object({ id: z.string() })), "@odata.nextLink": z.string().optional() });
const Item = z.object({
  id: z.string(),
  name: z.string().optional(),
  webUrl: z.string().optional(),
  size: z.number().optional(),
  lastModifiedDateTime: z.string().optional(),
  file: z.object({ mimeType: z.string().optional() }).optional(),
  deleted: z.object({}).optional(),
});
const Delta = z.object({ value: z.array(Item), "@odata.nextLink": z.string().optional(), "@odata.deltaLink": z.string().optional() });
const Page = z.object({ id: z.string(), name: z.string().optional(), title: z.string().optional(), webUrl: z.string().optional(), lastModifiedDateTime: z.string().optional() });
const Pages = z.object({ value: z.array(Page), "@odata.nextLink": z.string().optional() });
const WebPart = z.object({ innerHtml: z.string().optional() });
const Section = z.object({ columns: z.array(z.object({ webparts: z.array(WebPart).optional() })).optional(), webparts: z.array(WebPart).optional() });
const PageContent = Page.extend({ canvasLayout: z.object({ horizontalSections: z.array(Section).optional(), verticalSection: Section.nullish() }).nullish() });

type Candidate =
  | { readonly kind: "file"; readonly driveId: string; readonly item: z.output<typeof Item>; readonly changed: string }
  | { readonly kind: "page"; readonly siteId: string; readonly page: z.output<typeof Page>; readonly changed: string };

async function signIn(ctx: ConnectorContext, settings: z.output<typeof Settings>): Promise<Record<string, string>> {
  const body = new URLSearchParams({ client_id: settings.clientId, client_secret: settings.clientSecret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" });
  let token: z.output<typeof Token>;
  try {
    token = await fetchJson(ctx, `https://login.microsoftonline.com/${settings.tenantId}/oauth2/v2.0/token`, Token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
  } catch (error: unknown) {
    if (error instanceof HttpStatusError && (error.status === 400 || error.status === 401)) {
      throw new ConnectorError("Microsoft rejected the sign-in. Check the tenant ID, the client ID and the client secret.");
    }
    throw error;
  }
  return { authorization: `Bearer ${token.access_token}` };
}

/** `https://acme.sharepoint.com/sites/x` → the Graph address of the site. */
function siteAddress(url: string): string {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed?.protocol !== "https:" || !parsed.hostname.endsWith(".sharepoint.com")) {
    throw new ConnectorError(`"${url}" is not a SharePoint site address (https://<tenant>.sharepoint.com/sites/…).`);
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  return path === "" ? `${GRAPH}/sites/${parsed.hostname}` : `${GRAPH}/sites/${parsed.hostname}:${path}`;
}

async function paged<S extends z.ZodType<{ value: unknown[]; "@odata.nextLink"?: string | undefined }>>(ctx: ConnectorContext, url: string, schema: S, headers: Record<string, string>): Promise<z.output<S>["value"]> {
  const all: z.output<S>["value"] = [];
  let next: string | undefined = url;
  while (next !== undefined) {
    if (!next.startsWith(`${GRAPH}/`)) {
      throw new ConnectorError("Microsoft Graph pointed to an unexpected address.");
    }
    const page: z.output<S> = await fetchJson(ctx, next, schema, { headers });
    all.push(...page.value);
    next = page["@odata.nextLink"];
  }
  return all;
}

async function readFile(ctx: ConnectorContext, auth: Record<string, string>, driveId: string, item: z.output<typeof Item>): Promise<ConnectorDocument | null> {
  const name = item.name ?? item.id;
  if ((item.size ?? 0) > FILE_MAX_BYTES) {
    ctx.log(`Skipped "${name}": larger than 10 MB.`);
    return null;
  }
  const bytes = await fetchBytes(ctx, `${GRAPH}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(item.id)}/content`, { headers: auth });
  const text = fileToText(name, bytes, item.webUrl);
  if (text === undefined) {
    ctx.log(`Skipped "${name}": not readable.`);
    return null;
  }
  return {
    externalId: `drive:${driveId}:${item.id}`,
    title: name,
    url: item.webUrl ?? null,
    updatedAt: isoOrNull(item.lastModifiedDateTime),
    mime: "text/markdown",
    content: `# ${name}\n\n${text}`.slice(0, 399_000),
    metadata: { links: [], labels: [], requirementHint: false, extra: { driveId } },
    deleted: false,
  };
}

async function readPage(ctx: ConnectorContext, auth: Record<string, string>, siteId: string, pageId: string): Promise<ConnectorDocument | null> {
  let page: z.output<typeof PageContent>;
  try {
    page = await fetchJson(ctx, `${GRAPH}/sites/${encodeURIComponent(siteId)}/pages/${encodeURIComponent(pageId)}/microsoft.graph.sitePage?$expand=canvasLayout`, PageContent, { headers: auth });
  } catch (error: unknown) {
    if (error instanceof HttpStatusError && error.status === 404) {
      return null;
    }
    throw error;
  }
  const sections = [...(page.canvasLayout?.horizontalSections ?? []), ...(page.canvasLayout?.verticalSection == null ? [] : [page.canvasLayout.verticalSection])];
  const html = sections
    .flatMap((section) => [...(section.columns ?? []).flatMap((column) => column.webparts ?? []), ...(section.webparts ?? [])])
    .map((part) => part.innerHtml ?? "")
    .join("\n");
  const title = page.title ?? page.name ?? page.id;
  const converted = htmlToMarkdown(html, { baseUrl: page.webUrl });
  return {
    externalId: `page:${siteId}:${page.id}`,
    title,
    url: page.webUrl ?? null,
    updatedAt: isoOrNull(page.lastModifiedDateTime),
    mime: "text/markdown",
    content: `# ${title}\n\n${converted.markdown}`.slice(0, 399_000),
    metadata: { links: converted.links, labels: [], requirementHint: false, extra: { siteId } },
    deleted: false,
  };
}

function isoOrNull(value: string | undefined): string | null {
  return value === undefined || Number.isNaN(Date.parse(value)) ? null : new Date(value).toISOString();
}

export const sharepointConnector: Connector = {
  manifest: sharepointManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const siteUrls = listOf(settings.siteUrls);
    const driveIds = new Set(listOf(settings.driveIds));
    if (siteUrls.length === 0 && driveIds.size === 0) {
      throw new ConnectorError('Please give at least one entry in "Site addresses" or "Drive IDs".');
    }
    const auth = await signIn(ctx, settings);
    const candidates: Candidate[] = [];
    const removed: string[] = [];
    for (const url of siteUrls) {
      const site = await fetchJson(ctx, siteAddress(url), Site, { headers: auth });
      for (const drive of await paged(ctx, `${GRAPH}/sites/${encodeURIComponent(site.id)}/drives`, Drives, auth)) {
        driveIds.add(drive.id);
      }
      if (settings.includePages) {
        for (const page of await paged(ctx, `${GRAPH}/sites/${encodeURIComponent(site.id)}/pages/microsoft.graph.sitePage`, Pages, auth)) {
          const changed = page.lastModifiedDateTime ?? "";
          if (ctx.cursor === null || changed > ctx.cursor) {
            candidates.push({ kind: "page", siteId: site.id, page, changed });
          }
        }
      }
    }
    for (const driveId of driveIds) {
      // Delta query; SharePoint also takes a time stamp as the token and then returns what changed (and was deleted) since.
      const since = ctx.cursor === null ? "" : `?token=${encodeURIComponent(ctx.cursor)}`;
      for (const item of await paged(ctx, `${GRAPH}/drives/${encodeURIComponent(driveId)}/root/delta${since}`, Delta, auth)) {
        if (item.deleted !== undefined) {
          if (ctx.cursor !== null) {
            removed.push(`drive:${driveId}:${item.id}`);
          }
        } else if (item.file !== undefined && isReadableFile(item.name ?? "")) {
          const changed = item.lastModifiedDateTime ?? "";
          if (ctx.cursor === null || changed > ctx.cursor) {
            candidates.push({ kind: "file", driveId, item, changed });
          }
        }
      }
    }
    candidates.sort((a, b) => a.changed.localeCompare(b.changed));
    const limit = takeLimit(ctx);
    let delivered = 0;
    for (const externalId of removed.slice(0, limit)) {
      yield { externalId, title: externalId, url: null, updatedAt: null, mime: "text/markdown", content: "", metadata: { links: [], labels: [], requirementHint: false, extra: {} }, deleted: true };
      delivered += 1;
    }
    let cursor = ctx.cursor;
    let taken = 0;
    for (const candidate of candidates) {
      if (delivered >= limit) {
        break;
      }
      const document = candidate.kind === "file" ? await readFile(ctx, auth, candidate.driveId, candidate.item) : await readPage(ctx, auth, candidate.siteId, candidate.page.id);
      taken += 1;
      if (document !== null) {
        yield document;
        delivered += 1;
      }
      cursor = candidate.changed === "" ? cursor : candidate.changed;
    }
    const truncated = taken < candidates.length || removed.length > limit;
    // With deletions left over, the cursor stays so that the next run sees them again.
    return { cursor: removed.length > limit ? ctx.cursor : cursor, complete: ctx.cursor === null && !truncated };
  },

  async fetchOne(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const auth = await signIn(ctx, settings);
    const [kind, container, id] = externalId.split(":");
    if (container === undefined || id === undefined) {
      return null;
    }
    if (kind === "page") {
      return readPage(ctx, auth, container, id);
    }
    try {
      const item = await fetchJson(ctx, `${GRAPH}/drives/${encodeURIComponent(container)}/items/${encodeURIComponent(id)}`, Item, { headers: auth });
      return isReadableFile(item.name ?? "") ? await readFile(ctx, auth, container, item) : null;
    } catch (error: unknown) {
      if (error instanceof HttpStatusError && error.status === 404) {
        return null;
      }
      throw error;
    }
  },
};
