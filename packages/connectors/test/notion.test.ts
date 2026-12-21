import { describe, expect, it } from "vitest";
import { afterCursor, notionConnector, notionId } from "../src/connectors/notion.js";
import { collect, context, json, mockFetch } from "./helpers.js";

const ROOT = "0123456789abcdef0123456789abcdef";
const ROOT_ID = "01234567-89ab-cdef-0123-456789abcdef";
const SUB_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const settings = { rootIds: `https://www.notion.so/Product-${ROOT}` };
const secrets = { token: "ntn_secret_token" };

const page = (id: string, title: string, edited: string) => ({ object: "page", id, url: `https://www.notion.so/${id}`, last_edited_time: edited, properties: { Name: { type: "title", title: [{ plain_text: title }] } } });
const text = (value: string, extra: Record<string, unknown> = {}) => ({ rich_text: [{ plain_text: value, ...extra }] });

function notion() {
  return mockFetch(
    (request) => (request.url === `https://api.notion.com/v1/pages/${ROOT_ID}` ? json(page(ROOT_ID, "Product", "2026-02-01T10:00:00.000Z")) : undefined),
    (request) => (request.url === `https://api.notion.com/v1/pages/${SUB_ID}` ? json(page(SUB_ID, "Pricing", "2026-03-01T10:00:00.000Z")) : undefined),
    (request) =>
      request.url.startsWith(`https://api.notion.com/v1/blocks/${ROOT_ID}/children`)
        ? json({
            has_more: false,
            results: [
              { id: "b1", type: "heading_2", heading_2: text("Goals") },
              { id: "b2", type: "bulleted_list_item", has_children: true, bulleted_list_item: text("Fast", { annotations: { bold: true } }) },
              { id: "b3", type: "code", code: { ...text("a = 1"), language: "js" } },
              { id: SUB_ID, type: "child_page", has_children: true, child_page: { title: "Pricing" } },
            ],
          })
        : undefined,
    (request) => (request.url.includes("/blocks/b2/children") ? json({ has_more: false, results: [{ id: "b4", type: "to_do", to_do: { ...text("Measure"), checked: true } }] }) : undefined),
    (request) => (request.url.includes(`/blocks/${SUB_ID}/children`) ? json({ has_more: false, results: [{ id: "b5", type: "paragraph", paragraph: text("Free tier", { href: "https://example.com" }) }] }) : undefined),
  );
}

describe("notion connector", () => {
  it("reads a page with its subpages as Markdown", async () => {
    const { fetch, requests } = notion();
    const result = await collect(notionConnector, context({ settings, secrets, fetch }));
    expect(result.documents.map((document) => document.title)).toEqual(["Product", "Pricing"]);
    expect(result.documents[0]?.content).toContain("## Goals\n\n- **Fast**\n\n  - [x] Measure\n\n```js\na = 1\n```\n\n- [[Pricing]]");
    expect(result.documents[1]?.content).toContain("[Free tier](https://example.com)");
    expect(result).toMatchObject({ complete: true, cursor: "2026-03-01T10:00:00.000Z" });
    expect(requests[0]?.headers["notion-version"]).toBe("2022-06-28");
  });

  it("returns only pages edited since the cursor and marks a cut-off run", async () => {
    const changed = await collect(notionConnector, context({ settings, secrets, fetch: notion().fetch, cursor: "2026-02-15T00:00:00.000Z" }));
    expect(changed.documents.map((document) => document.title)).toEqual(["Pricing"]);
    const cut = await collect(notionConnector, context({ settings, secrets, fetch: notion().fetch, limit: 1 }));
    expect(cut.cursor).toBe(`2026-02-01T10:00:00.000Z|${ROOT_ID}`);
    const rest = await collect(notionConnector, context({ settings, secrets, fetch: notion().fetch, cursor: cut.cursor }));
    expect(rest.documents.map((document) => document.title)).toEqual(["Pricing"]);
    expect(afterCursor("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", "a")).toBe(true);
  });

  it("reads the pages of a database root and explains a page that is not shared", async () => {
    const database = mockFetch(
      (request) => (request.url === `https://api.notion.com/v1/databases/${ROOT_ID}/query` ? json({ has_more: false, results: [page(SUB_ID, "Row", "2026-01-01T00:00:00.000Z")] }) : undefined),
      (request) => (request.url.includes("/children") ? json({ has_more: false, results: [] }) : undefined),
    );
    const result = await collect(notionConnector, context({ settings, secrets, fetch: database.fetch }));
    expect(result.documents.map((document) => document.title)).toEqual(["Row"]);
    await expect(collect(notionConnector, context({ settings, secrets, fetch: mockFetch().fetch }))).rejects.toThrow(/Add the integration/);
    expect(() => notionId("nope")).toThrow(/not a Notion/);
  });
});
