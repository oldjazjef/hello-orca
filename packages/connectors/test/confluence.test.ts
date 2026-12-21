import { describe, expect, it } from "vitest";
import { confluenceConnector } from "../src/connectors/confluence.js";
import { ConnectorError } from "../src/types.js";
import { collect, context, json, mockFetch } from "./helpers.js";

const settings = { baseUrl: "https://acme.atlassian.net", email: "ada@acme.test", spaceKeys: "ENG" };
const secrets = { apiToken: "tok-secret-1234" };

function wiki() {
  return mockFetch(
    (request) => (request.url.startsWith("https://acme.atlassian.net/wiki/api/v2/spaces?keys=ENG") ? json({ results: [{ id: "10", key: "ENG" }] }) : undefined),
    (request) =>
      request.url.startsWith("https://acme.atlassian.net/wiki/api/v2/spaces/10/pages?")
        ? json({
            results: [
              { id: "3", title: "Newest", spaceId: "10", version: { createdAt: "2026-02-03T00:00:00.000Z" }, _links: { webui: "/spaces/ENG/pages/3/Newest" } },
              { id: "1", title: "Oldest", spaceId: "10", version: { createdAt: "2026-01-01T00:00:00.000Z" }, _links: { webui: "/spaces/ENG/pages/1/Oldest" } },
              { id: "2", title: "Middle", spaceId: "10", version: { createdAt: "2026-01-15T00:00:00.000Z" }, _links: { webui: "/spaces/ENG/pages/2/Middle" } },
            ],
          })
        : undefined,
    (request) => {
      const match = /\/pages\/(\d)\?body-format=storage/.exec(request.url);
      if (match === null) {
        return undefined;
      }
      const id = match[1] ?? "";
      const title = { "1": "Oldest", "2": "Middle", "3": "Newest" }[id] ?? "?";
      return json({ id, title, spaceId: "10", version: { createdAt: "2026-01-01T00:00:00.000Z" }, body: { storage: { value: `<h2>${title}</h2><p>Body of <a href="/wiki/spaces/ENG/pages/9">nine</a></p>` } }, _links: { webui: `/spaces/ENG/pages/${id}/${title}` } });
    },
  );
}

describe("confluence connector", () => {
  it("lists pages oldest first, converts them to Markdown and uses Basic auth", async () => {
    const { fetch, requests } = wiki();
    const result = await collect(confluenceConnector, context({ settings, secrets, fetch }));
    expect(result.documents.map((document) => document.title)).toEqual(["Oldest", "Middle", "Newest"]);
    const first = result.documents[0];
    expect(first?.externalId).toBe("1");
    expect(first?.url).toBe("https://acme.atlassian.net/wiki/spaces/ENG/pages/1/Oldest");
    expect(first?.content).toContain("# Oldest");
    expect(first?.content).toContain("[nine](https://acme.atlassian.net/wiki/spaces/ENG/pages/9)");
    expect(result.complete).toBe(true);
    expect(result.cursor).toBe("2026-02-03T00:00:00.000Z");
    expect(requests[0]?.headers["authorization"]).toBe(`Basic ${Buffer.from("ada@acme.test:tok-secret-1234").toString("base64")}`);
  });

  it("changesSince: only pages after the cursor", async () => {
    const { fetch, requests } = wiki();
    const result = await collect(confluenceConnector, context({ settings, secrets, fetch, cursor: "2026-01-10T00:00:00.000Z" }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["2", "3"]);
    expect(result.complete).toBe(false);
    expect(requests.filter((request) => request.url.includes("body-format")).length).toBe(2);
  });

  it("respects the limit, advances the cursor only as far as it read and reports an incomplete run", async () => {
    const { fetch } = wiki();
    const result = await collect(confluenceConnector, context({ settings, secrets, fetch, limit: 2 }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["1", "2"]);
    expect(result.cursor).toBe("2026-01-15T00:00:00.000Z");
    expect(result.complete).toBe(false);
  });

  it("explains a rejected token and a missing space without leaking the token", async () => {
    const unauthorized = mockFetch(() => new Response("no", { status: 401 }));
    await expect(collect(confluenceConnector, context({ settings, secrets, fetch: unauthorized.fetch }))).rejects.toThrow(/rejected the credentials/);
    const noSpace = mockFetch((request) => (request.url.includes("/spaces?keys=") ? json({ results: [] }) : undefined));
    await expect(collect(confluenceConnector, context({ settings, secrets, fetch: noSpace.fetch }))).rejects.toThrow(/Space not found.*ENG/);
    await expect(collect(confluenceConnector, context({ settings: { baseUrl: "https://acme.atlassian.net" }, secrets, fetch: noSpace.fetch }))).rejects.toThrow(ConnectorError);
    try {
      await collect(confluenceConnector, context({ settings, secrets, fetch: unauthorized.fetch }));
    } catch (error: unknown) {
      expect(String(error)).not.toContain("tok-secret-1234");
    }
  });
});
