import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildJql, jiraConnector, jqlDate } from "../src/connectors/jira.js";
import { collect, context, json, mockFetch } from "./helpers.js";

const settings = { baseUrl: "https://acme.atlassian.net", email: "ada@acme.test", jql: "project = ENG ORDER BY created DESC", requirementTypes: "Story, Requirement" };
const secrets = { apiToken: "tok" };

const story = {
  key: "ENG-1",
  fields: {
    summary: "Users can reset passwords",
    description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "As a user I want to reset my password." }] }] },
    updated: "2026-02-01T10:00:00.000+0000",
    status: { name: "In Progress" },
    issuetype: { name: "Story" },
    labels: ["auth"],
    project: { key: "ENG" },
    issuelinks: [{ type: { name: "Blocks", inward: "is blocked by", outward: "blocks" }, outwardIssue: { key: "ENG-2" } }],
  },
};
const bug = { key: "ENG-2", fields: { summary: "Crash", description: null, updated: "2026-02-02T10:00:00.000+0000", status: { name: "Open" }, issuetype: { name: "Bug" } } };

describe("jira connector", () => {
  it("searches with JQL, converts ADF and marks stories as requirement hints", async () => {
    const { fetch, requests } = mockFetch((request) => (request.url === "https://acme.atlassian.net/rest/api/3/search/jql" ? json({ issues: [story, bug], isLast: true }) : undefined));
    const result = await collect(jiraConnector, context({ settings, secrets, fetch }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["ENG-1", "ENG-2"]);
    const first = result.documents[0];
    expect(first?.title).toBe("ENG-1: Users can reset passwords");
    expect(first?.url).toBe("https://acme.atlassian.net/browse/ENG-1");
    expect(first?.content).toContain("**Status:** In Progress");
    expect(first?.content).toContain("As a user I want to reset my password.");
    expect(first?.metadata.requirementHint).toBe(true);
    expect(first?.metadata.labels).toEqual(["auth"]);
    expect(first?.metadata.links).toEqual([{ kind: "issue", target: "ENG-2", title: "blocks", url: "https://acme.atlassian.net/browse/ENG-2" }]);
    expect(result.documents[1]?.metadata.requirementHint).toBe(false);
    expect(result.documents[1]?.content).toContain("_No description._");
    expect(result.cursor).toBe("2026-02-02T10:00:00.000Z");
    expect(result.complete).toBe(true);
    const body = z.object({ jql: z.string() }).parse(JSON.parse(requests[0]?.body ?? "{}"));
    expect(body.jql).toBe("(project = ENG) ORDER BY updated ASC");
  });

  it("follows pages with nextPageToken and stops at the limit", async () => {
    let calls = 0;
    const { fetch } = mockFetch((request) => {
      calls += 1;
      const token = z.object({ nextPageToken: z.string().optional() }).parse(JSON.parse(request.body ?? "{}")).nextPageToken;
      return json(token === undefined ? { issues: [story], nextPageToken: "p2" } : { issues: [bug], isLast: true });
    });
    const all = await collect(jiraConnector, context({ settings, secrets, fetch }));
    expect(all.documents.length).toBe(2);
    const limited = await collect(jiraConnector, context({ settings, secrets, fetch, limit: 1 }));
    expect(limited.documents.length).toBe(1);
    expect(limited.complete).toBe(false);
    expect(calls).toBe(3);
  });

  it("builds the incremental JQL", () => {
    expect(buildJql("project = ENG ORDER BY rank", "2026-02-01T10:07:30.000Z")).toBe('(project = ENG) AND updated >= "2026/02/01 10:07" ORDER BY updated ASC');
    expect(buildJql("order by created", null)).toBe("ORDER BY updated ASC");
    expect(jqlDate("2026-12-31T23:59:59.000Z")).toBe("2026/12/31 23:59");
  });

  it("reports a bad JQL answer as an unexpected format", async () => {
    const { fetch } = mockFetch(() => json({ nonsense: true }));
    await expect(collect(jiraConnector, context({ settings, secrets, fetch }))).rejects.toThrow(/unexpected format/);
  });
});
