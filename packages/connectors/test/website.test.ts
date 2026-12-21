import { describe, expect, it } from "vitest";
import { canonicalUrl, parseRobots, parseSitemap, websiteConnector } from "../src/connectors/website.js";
import { collect, context, html, mockFetch } from "./helpers.js";

const page = (title: string, links: string[]): string => `<html><head><title>${title}</title></head><body><nav>menu</nav><h1>${title}</h1><p>Text of ${title}</p>${links.map((link) => `<a href="${link}">l</a>`).join("")}</body></html>`;

describe("robots.txt", () => {
  const rules = parseRobots("User-agent: *\nDisallow: /private/\nAllow: /private/public\nCrawl-delay: 2\n\nUser-agent: hello-orca-connector\nDisallow: /secret$\n");
  it("prefers the group that names the agent", () => {
    expect(rules.allowed("/secret")).toBe(false);
    expect(rules.allowed("/secret/x")).toBe(true);
    expect(rules.allowed("/private/a")).toBe(true);
  });
  it("applies the longest rule and wildcards for the generic group", () => {
    const generic = parseRobots("User-agent: *\nDisallow: /private/\nAllow: /private/public\nDisallow: /*.pdf$");
    expect(generic.allowed("/private/a")).toBe(false);
    expect(generic.allowed("/private/public/x")).toBe(true);
    expect(generic.allowed("/files/a.pdf")).toBe(false);
    expect(generic.allowed("/files/a.pdf?x=1")).toBe(true);
    expect(parseRobots("User-agent: *\nCrawl-delay: 3").crawlDelay).toBe(3);
  });
  it("allows everything without rules", () => {
    expect(parseRobots("").allowed("/anything")).toBe(true);
  });
});

describe("sitemap", () => {
  it("reads urlset and index entries", () => {
    expect(parseSitemap("<urlset><url><loc>https://a.test/1</loc></url><url><loc> https://a.test/2?x=1&amp;y=2 </loc></url></urlset>")).toEqual({ urls: ["https://a.test/1", "https://a.test/2?x=1&y=2"], index: false });
    expect(parseSitemap("<sitemapindex><sitemap><loc>https://a.test/s1.xml</loc></sitemap></sitemapindex>").index).toBe(true);
  });
  it("canonicalizes addresses", () => {
    expect(canonicalUrl("/a#frag", "https://a.test/x/")).toBe("https://a.test/a");
    expect(canonicalUrl("ftp://a.test/")).toBeUndefined();
  });
});

describe("website connector", () => {
  const site = () =>
    mockFetch(
      (request) => (request.url === "https://docs.test/robots.txt" ? new Response("User-agent: *\nDisallow: /admin\n") : undefined),
      (request) => (request.url === "https://docs.test/" ? html(page("Home", ["/guide", "/admin/panel", "https://other.test/x", "/logo.png", "/guide#top"]), { "last-modified": "Tue, 03 Feb 2026 10:00:00 GMT" }) : undefined),
      (request) => (request.url === "https://docs.test/guide" ? html(page("Guide", ["/deep"])) : undefined),
      (request) => (request.url === "https://docs.test/deep" ? html(page("Deep", [])) : undefined),
      (request) => (request.url === "https://docs.test/sitemap.xml" ? new Response("<urlset><url><loc>https://docs.test/guide</loc></url><url><loc>https://elsewhere.test/x</loc></url></urlset>", { headers: { "content-type": "application/xml" } }) : undefined),
    );

  it("crawls same-domain links to the depth, skips robots-disallowed pages, assets and other domains", async () => {
    const { fetch, requests } = site();
    const result = await collect(websiteConnector, context({ settings: { urls: "https://docs.test/", maxDepth: 1, maxPages: 10 }, fetch }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["https://docs.test/", "https://docs.test/guide"]);
    const home = result.documents[0];
    expect(home?.title).toBe("Home");
    expect(home?.content).toBe("# Home\n\nText of Home\n\n[l](https://docs.test/guide)[l](https://docs.test/admin/panel)[l](https://other.test/x)[l](https://docs.test/logo.png)[l](https://docs.test/guide#top)");
    expect(home?.updatedAt).toBe("2026-02-03T10:00:00.000Z");
    expect(home?.metadata.links.map((link) => link.target)).toEqual(["https://docs.test/guide", "https://docs.test/admin/panel", "https://docs.test/logo.png", "https://docs.test/guide#top"]);
    expect(requests.some((request) => request.url.includes("/admin/panel"))).toBe(false);
    expect(requests.some((request) => request.url.includes("other.test/x"))).toBe(false);
    expect(requests.some((request) => request.url.includes("logo.png"))).toBe(false);
    expect(result.complete).toBe(true);
  });

  it("depth 0 reads only the given pages; maxPages and the run limit cap the crawl", async () => {
    const zero = await collect(websiteConnector, context({ settings: { urls: "https://docs.test/", maxDepth: 0 }, fetch: site().fetch }));
    expect(zero.documents.length).toBe(1);
    const capped = await collect(websiteConnector, context({ settings: { urls: "https://docs.test/", maxDepth: 3, maxPages: 2 }, fetch: site().fetch }));
    expect(capped.documents.length).toBe(2);
    expect(capped.complete).toBe(false);
  });

  it("expands a sitemap and keeps to its own domain", async () => {
    const { fetch } = site();
    const result = await collect(websiteConnector, context({ settings: { urls: "https://docs.test/sitemap.xml", maxDepth: 0 }, fetch }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["https://docs.test/guide"]);
  });

  it("stays away when robots.txt cannot be read (server error) and allows when there is none (404)", async () => {
    const broken = mockFetch((request) => (request.url.endsWith("/robots.txt") ? new Response("", { status: 500 }) : html(page("X", []))));
    expect((await collect(websiteConnector, context({ settings: { urls: "https://docs.test/", maxDepth: 0 }, fetch: broken.fetch }))).documents.length).toBe(0);
    const none = mockFetch((request) => (request.url.endsWith("/robots.txt") ? new Response("", { status: 404 }) : html(page("X", []))));
    expect((await collect(websiteConnector, context({ settings: { urls: "https://docs.test/", maxDepth: 0 }, fetch: none.fetch }))).documents.length).toBe(1);
  });
});
