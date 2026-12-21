import type { ConnectorDocument, ConnectorManifest } from "@orca/protocol";
import { z } from "zod";
import { fetchText } from "../http.js";
import { htmlToMarkdown, decodeEntities } from "../html.js";
import { listOf, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, HttpStatusError, type RunSummary } from "../types.js";

export const websiteManifest: ConnectorManifest = {
  id: "website",
  name: "Website",
  version: "1.0.0",
  description: "Pages of a website: a list of URLs or a sitemap.xml, only on the same domain, with a depth and page limit. Respects robots.txt.",
  capabilities: ["list", "fetch"],
  webhook: false,
  network: { hostFields: ["urls"], hosts: [] },
  settings: [
    { key: "urls", label: "Start addresses", kind: "textarea", secret: false, required: true, placeholder: "https://docs.example.com/\nhttps://example.com/sitemap.xml", description: "One address per line: pages or sitemap.xml files." },
    { key: "maxDepth", label: "Link depth", kind: "number", secret: false, required: false, default: 1, description: "0 = only the given pages; 1 = also the pages they link to on the same domain, and so on (at most 5)." },
    { key: "maxPages", label: "Most pages", kind: "number", secret: false, required: false, default: 50, description: "Upper limit of pages per sync (the source's document limit applies as well)." },
  ],
};

const Settings = z.object({
  urls: z.string().min(1),
  maxDepth: z.coerce.number().int().min(0).max(5).default(1),
  maxPages: z.coerce.number().int().min(1).max(2000).default(50),
});
const LABELS = { urls: "Start addresses", maxDepth: "Link depth", maxPages: "Most pages" };

const USER_AGENT = "hello-orca-connector";
const MAX_SITEMAP_URLS = 2000;

// ---------------------------------------------------------------- robots.txt

export interface RobotsRules {
  /** Whether the user agent may fetch the path (with query). */
  allowed(pathWithQuery: string): boolean;
  /** Seconds the site asks to wait between requests (0 = none). */
  readonly crawlDelay: number;
}

/** Parses a robots.txt for one agent: the group that names the agent wins over `*`; the longest matching rule wins, Allow beats Disallow on a tie. */
export function parseRobots(text: string, agent: string = USER_AGENT): RobotsRules {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[]; delay: number }[] = [];
  let current: { agents: string[]; rules: { allow: boolean; path: string }[]; delay: number } | undefined;
  let collectingAgents = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const separator = line.indexOf(":");
    if (separator < 0) {
      continue;
    }
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (field === "user-agent") {
      if (!collectingAgents || current === undefined) {
        current = { agents: [], rules: [], delay: 0 };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      collectingAgents = true;
      continue;
    }
    collectingAgents = false;
    if (current === undefined) {
      continue;
    }
    if (field === "allow" || field === "disallow") {
      if (value !== "") {
        current.rules.push({ allow: field === "allow", path: value });
      }
    } else if (field === "crawl-delay") {
      current.delay = Math.min(10, Number(value) || 0);
    }
  }
  const lower = agent.toLowerCase();
  const named = groups.filter((group) => group.agents.some((name) => name !== "*" && lower.includes(name)));
  const chosen = named.length > 0 ? named : groups.filter((group) => group.agents.includes("*"));
  const rules = chosen.flatMap((group) => group.rules);
  const crawlDelay = Math.max(0, ...chosen.map((group) => group.delay));
  return {
    crawlDelay,
    allowed(pathWithQuery: string): boolean {
      let best: { allow: boolean; length: number } | undefined;
      for (const rule of rules) {
        if (matchesRule(rule.path, pathWithQuery) && (best === undefined || rule.path.length > best.length || (rule.path.length === best.length && rule.allow))) {
          best = { allow: rule.allow, length: rule.path.length };
        }
      }
      return best?.allow ?? true;
    },
  };
}

function matchesRule(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const expression = `^${body.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}${anchored ? "$" : ""}`;
  return new RegExp(expression).test(path);
}

const ALLOW_ALL: RobotsRules = { allowed: () => true, crawlDelay: 0 };
const DISALLOW_ALL: RobotsRules = { allowed: () => false, crawlDelay: 0 };

// ---------------------------------------------------------------- sitemap

/** The `<loc>` entries of a sitemap or sitemap index and whether it is an index. */
export function parseSitemap(xml: string): { urls: string[]; index: boolean } {
  const index = /<sitemapindex[\s>]/i.test(xml);
  const urls = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].flatMap((match) => (match[1] === undefined ? [] : [decodeEntities(match[1])]));
  return { urls, index };
}

// ---------------------------------------------------------------- crawling

/** Canonical form of a page address: no fragment, default ports removed, trailing slash of the root kept. */
export function canonicalUrl(value: string, base?: string): string | undefined {
  if (!URL.canParse(value, base)) {
    return undefined;
  }
  const url = new URL(value, base);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return undefined;
  }
  url.hash = "";
  return url.toString();
}

function sameSite(a: string, b: ReadonlySet<string>): boolean {
  return b.has(new URL(a).hostname.toLowerCase());
}

const ASSET = /\.(png|jpe?g|gif|svg|webp|ico|css|js|mjs|pdf|zip|gz|tgz|mp4|mp3|woff2?|ttf|xml|json|rss|atom)(\?|$)/i;

export const websiteConnector: Connector = {
  manifest: websiteManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const starts = listOf(settings.urls).flatMap((entry) => {
      const url = canonicalUrl(entry.includes("://") ? entry : `https://${entry}`);
      if (url === undefined) {
        throw new ConnectorError(`"${entry}" is not a valid web address.`);
      }
      return [url];
    });
    const domains = new Set(starts.map((url) => new URL(url).hostname.toLowerCase()));
    const limit = Math.min(takeLimit(ctx), settings.maxPages);
    const robots = new Map<string, RobotsRules>();
    const rulesFor = async (url: string): Promise<RobotsRules> => {
      const origin = new URL(url).origin;
      const known = robots.get(origin);
      if (known !== undefined) {
        return known;
      }
      let rules: RobotsRules;
      try {
        rules = parseRobots((await fetchText(ctx, `${origin}/robots.txt`)).text);
      } catch (error: unknown) {
        // No robots.txt (4xx) = everything allowed; a server error or an unreachable site = stay away.
        rules = error instanceof HttpStatusError && error.status >= 400 && error.status < 500 ? ALLOW_ALL : DISALLOW_ALL;
      }
      robots.set(origin, rules);
      return rules;
    };

    const queue: { url: string; depth: number }[] = [];
    const queued = new Set<string>();
    const enqueue = (url: string, depth: number): void => {
      if (!queued.has(url) && sameSite(url, domains)) {
        queued.add(url);
        queue.push({ url, depth });
      }
    };
    for (const start of starts) {
      if (isSitemapAddress(start)) {
        for (const page of await expandSitemap(ctx, start, domains)) {
          enqueue(page, 0);
        }
      } else {
        enqueue(start, 0);
      }
    }

    let delivered = 0;
    let skippedByRobots = 0;
    let cursorIndex = 0;
    while (cursorIndex < queue.length && delivered < limit) {
      const item = queue[cursorIndex];
      cursorIndex += 1;
      if (item === undefined) {
        break;
      }
      const target = new URL(item.url);
      const rules = await rulesFor(item.url);
      if (!rules.allowed(`${target.pathname}${target.search}`)) {
        skippedByRobots += 1;
        continue;
      }
      if (rules.crawlDelay > 0 && delivered > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, rules.crawlDelay * 1000));
      }
      let page: { text: string; headers: Headers };
      try {
        page = await fetchText(ctx, item.url, { headers: { accept: "text/html,application/xhtml+xml" } });
      } catch (error: unknown) {
        if (error instanceof HttpStatusError) {
          ctx.log(`${item.url}: ${error.message}`);
          continue;
        }
        throw error;
      }
      const type = page.headers.get("content-type") ?? "text/html";
      if (!/html|xml/i.test(type)) {
        continue;
      }
      const converted = htmlToMarkdown(page.text, { baseUrl: item.url, dropChrome: true });
      const title = converted.title ?? target.pathname;
      const modified = page.headers.get("last-modified");
      const updated = modified !== null && !Number.isNaN(new Date(modified).getTime()) ? new Date(modified).toISOString() : null;
      const links = converted.links.filter((link) => link.url !== undefined && sameSite(link.url, domains));
      yield {
        externalId: item.url,
        title: title.slice(0, 500),
        url: item.url,
        updatedAt: updated,
        mime: "text/markdown",
        content: converted.markdown.slice(0, 399_000),
        metadata: { links, labels: [], requirementHint: false, extra: {} },
        deleted: false,
      };
      delivered += 1;
      if (item.depth < settings.maxDepth) {
        for (const link of converted.links) {
          const next = link.url === undefined ? undefined : canonicalUrl(link.url);
          if (next !== undefined && !ASSET.test(next)) {
            enqueue(next, item.depth + 1);
          }
        }
      }
    }
    if (skippedByRobots > 0) {
      ctx.log(`${String(skippedByRobots)} page(s) skipped because robots.txt asks crawlers to stay away.`);
    }
    // The whole site counts as enumerated only if the queue was worked off completely.
    return { cursor: null, complete: cursorIndex >= queue.length };
  },

  async fetchOne(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null> {
    const url = canonicalUrl(externalId);
    if (url === undefined) {
      return null;
    }
    const page = await fetchText(ctx, url, { headers: { accept: "text/html" } });
    const converted = htmlToMarkdown(page.text, { baseUrl: url, dropChrome: true });
    return { externalId: url, title: (converted.title ?? url).slice(0, 500), url, updatedAt: null, mime: "text/markdown", content: converted.markdown.slice(0, 399_000), metadata: { links: converted.links, labels: [], requirementHint: false, extra: {} }, deleted: false };
  },
};

function isSitemapAddress(url: string): boolean {
  return /sitemap[^/]*\.xml(\.gz)?$/i.test(new URL(url).pathname);
}

async function expandSitemap(ctx: ConnectorContext, url: string, domains: ReadonlySet<string>, depth = 0): Promise<string[]> {
  if (depth > 2) {
    return [];
  }
  const { text } = await fetchText(ctx, url, { headers: { accept: "application/xml,text/xml" } });
  const parsed = parseSitemap(text);
  const result: string[] = [];
  for (const entry of parsed.urls) {
    const canonical = canonicalUrl(entry);
    if (canonical === undefined || !sameSite(canonical, domains) || result.length >= MAX_SITEMAP_URLS) {
      continue;
    }
    if (parsed.index) {
      result.push(...(await expandSitemap(ctx, canonical, domains, depth + 1)));
    } else {
      result.push(canonical);
    }
  }
  return result.slice(0, MAX_SITEMAP_URLS);
}
