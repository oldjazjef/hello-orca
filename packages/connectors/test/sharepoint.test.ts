import { deflateRawSync } from "node:zlib";
import { connectorAllowedHosts } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { sharepointConnector, sharepointManifest } from "../src/connectors/sharepoint.js";
import { collect, context, json, mockFetch } from "./helpers.js";
import { docx } from "./zip.js";

const settings = { tenantId: "acme.onmicrosoft.com", clientId: "app-id", siteUrls: "https://acme.sharepoint.com/sites/product" };
const secrets = { clientSecret: "very-secret-value" };

function graph() {
  return mockFetch(
    (request) => (request.url === "https://login.microsoftonline.com/acme.onmicrosoft.com/oauth2/v2.0/token" ? json({ access_token: "graph-token" }) : undefined),
    (request) => (request.url === "https://graph.microsoft.com/v1.0/sites/acme.sharepoint.com:/sites/product" ? json({ id: "acme,1,2" }) : undefined),
    (request) => (request.url.endsWith("/drives") ? json({ value: [{ id: "d1" }] }) : undefined),
    (request) => (request.url.endsWith("/pages/microsoft.graph.sitePage") ? json({ value: [{ id: "p1", title: "Start", lastModifiedDateTime: "2026-01-05T00:00:00Z", webUrl: "https://acme.sharepoint.com/sites/product/SitePages/Start.aspx" }] }) : undefined),
    (request) => (request.url.includes("/pages/p1/") ? json({ id: "p1", title: "Start", lastModifiedDateTime: "2026-01-05T00:00:00Z", canvasLayout: { horizontalSections: [{ columns: [{ webparts: [{ innerHtml: "<h2>Goals</h2><p>Ship it</p>" }] }] }] } }) : undefined),
    (request) =>
      request.url === "https://graph.microsoft.com/v1.0/drives/d1/root/delta"
        ? json({
            value: [
              { id: "f1", name: "Spec.docx", file: {}, size: 100, lastModifiedDateTime: "2026-02-01T00:00:00Z", webUrl: "https://acme.sharepoint.com/Spec.docx" },
              { id: "f2", name: "photo.png", file: {}, lastModifiedDateTime: "2026-02-02T00:00:00Z" },
              { id: "folder", name: "Docs" },
            ],
            "@odata.nextLink": "https://graph.microsoft.com/v1.0/drives/d1/root/delta?token=next",
          })
        : undefined,
    (request) => (request.url.endsWith("delta?token=next") ? json({ value: [{ id: "f3", name: "notes.md", file: {}, lastModifiedDateTime: "2026-03-01T00:00:00Z" }] }) : undefined),
    (request) => (request.url.includes("delta?token=2026-02-01") ? json({ value: [{ id: "f3", name: "notes.md", file: {}, lastModifiedDateTime: "2026-03-01T00:00:00Z" }, { id: "gone", deleted: {} }] }) : undefined),
    (request) => (request.url.endsWith("/items/f1/content") ? new Response(new Uint8Array(docx([{ style: "Heading1", text: "Payments" }, { text: "Use EUR &amp; CHF" }], deflateRawSync))) : undefined),
    (request) => (request.url.endsWith("/items/f3/content") ? new Response("Plain notes") : undefined),
  );
}

describe("sharepoint connector", () => {
  it("signs in with client credentials and reads site pages and library files oldest first", async () => {
    const { fetch, requests } = graph();
    const result = await collect(sharepointConnector, context({ settings, secrets, fetch }));
    expect(result.documents.map((document) => document.title)).toEqual(["Start", "Spec.docx", "notes.md"]);
    expect(result.documents[0]?.content).toContain("## Goals");
    expect(result.documents[1]?.content).toContain("# Payments\n\nUse EUR & CHF");
    expect(result.documents[1]?.externalId).toBe("drive:d1:f1");
    expect(result).toMatchObject({ complete: true, cursor: "2026-03-01T00:00:00Z" });
    expect(requests[0]?.body).toContain("client_secret=very-secret-value");
    expect(requests[1]?.headers["authorization"]).toBe("Bearer graph-token");
  });

  it("asks delta for changes since the cursor and reports deletions", async () => {
    const { fetch } = graph();
    const result = await collect(sharepointConnector, context({ settings, secrets, fetch, cursor: "2026-02-01T00:00:00Z" }));
    expect(result.documents.map((document) => [document.externalId, document.deleted])).toEqual([
      ["drive:d1:gone", true],
      ["drive:d1:f3", false],
    ]);
    expect(result.complete).toBe(false);
  });

  it("stops at the limit and keeps the cursor at what it read", async () => {
    const { fetch } = graph();
    const result = await collect(sharepointConnector, context({ settings, secrets, fetch, limit: 2 }));
    expect(result.documents).toHaveLength(2);
    expect(result).toMatchObject({ complete: false, cursor: "2026-02-01T00:00:00Z" });
  });

  it("explains a wrong secret without leaking it, refuses other hosts and needs a site or drive", async () => {
    const denied = mockFetch(() => new Response("no", { status: 401 }));
    await expect(collect(sharepointConnector, context({ settings, secrets, fetch: denied.fetch }))).rejects.toThrow(/rejected the sign-in/);
    const { fetch } = graph();
    await expect(collect(sharepointConnector, context({ settings: { ...settings, siteUrls: "https://evil.example/sites/x" }, secrets, fetch }))).rejects.toThrow(/not a SharePoint site/);
    await expect(collect(sharepointConnector, context({ settings: { ...settings, siteUrls: "" }, secrets, fetch }))).rejects.toThrow(/at least one entry/);
  });

  it("is allowed to reach exactly the Microsoft hosts", () => {
    expect(connectorAllowedHosts(sharepointManifest, settings)).toEqual(["*.sharepoint.com", "graph.microsoft.com", "login.microsoftonline.com"]);
  });
});
