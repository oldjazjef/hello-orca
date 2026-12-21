import type { ConnectorDocument, ConnectorManifest } from "@orca/protocol";
import { z } from "zod";
import { adfToText } from "../adf.js";
import { type BaseUrl, basicAuth, fetchJson, normalizeBaseUrl } from "../http.js";
import { listOf, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, type RunSummary } from "../types.js";

export const jiraManifest: ConnectorManifest = {
  id: "jira",
  name: "Jira",
  version: "1.0.0",
  description: "Issues of Jira Cloud (REST API v3, JQL search). Stories and issues of the requirement types are marked as requirement hints for the extraction.",
  capabilities: ["list", "fetch", "changesSince"],
  webhook: true,
  network: { hostFields: ["baseUrl"], hosts: [] },
  settings: [
    { key: "baseUrl", label: "Jira address", kind: "url", secret: false, required: true, placeholder: "https://acme.atlassian.net" },
    { key: "email", label: "E-mail of the account", kind: "text", secret: false, required: true },
    { key: "apiToken", label: "API token", kind: "text", secret: true, required: true, description: "Create it at id.atlassian.com → Security → API tokens." },
    { key: "jql", label: "JQL", kind: "textarea", secret: false, required: true, default: "project = ENG ORDER BY updated ASC", placeholder: "project = ENG AND statusCategory != Done", description: "Which issues to read. An ORDER BY is replaced by updated ascending." },
    { key: "requirementTypes", label: "Requirement issue types", kind: "text", secret: false, required: false, default: "Story, Requirement", description: "Issues of these types become requirement hints." },
  ],
};

const Settings = z.object({ baseUrl: z.string().min(1), email: z.string().min(1), apiToken: z.string().min(1), jql: z.string().min(1), requirementTypes: z.string().optional() });
const LABELS = { baseUrl: "Jira address", email: "E-mail of the account", apiToken: "API token", jql: "JQL", requirementTypes: "Requirement issue types" };

const Issue = z.object({
  key: z.string(),
  fields: z.object({
    summary: z.string().default(""),
    description: z.unknown().optional(),
    updated: z.string().optional(),
    status: z.object({ name: z.string() }).nullish(),
    issuetype: z.object({ name: z.string() }).nullish(),
    priority: z.object({ name: z.string() }).nullish(),
    labels: z.array(z.string()).default([]),
    project: z.object({ key: z.string() }).nullish(),
    parent: z.object({ key: z.string() }).nullish(),
    issuelinks: z
      .array(
        z.object({
          type: z.object({ name: z.string(), inward: z.string().optional(), outward: z.string().optional() }).optional(),
          inwardIssue: z.object({ key: z.string() }).optional(),
          outwardIssue: z.object({ key: z.string() }).optional(),
        }),
      )
      .default([]),
  }),
});
const SearchResponse = z.object({ issues: z.array(Issue), nextPageToken: z.string().optional(), isLast: z.boolean().optional() });
const FIELDS = ["summary", "description", "updated", "status", "issuetype", "priority", "labels", "project", "parent", "issuelinks"];
const PAGE_SIZE = 50;

/** The JQL for a run: the user's query without its ORDER BY, narrowed to issues updated after the cursor, oldest first. */
export function buildJql(userJql: string, cursor: string | null): string {
  const base = userJql.replace(/\border\s+by\b[\s\S]*$/i, "").trim();
  const clauses = [base === "" ? undefined : `(${base})`, cursor === null ? undefined : `updated >= "${jqlDate(cursor)}"`].filter((clause) => clause !== undefined);
  return `${clauses.join(" AND ")}${clauses.length > 0 ? " " : ""}ORDER BY updated ASC`;
}

/** JQL dates have minute precision: `yyyy/MM/dd HH:mm` (UTC); rounding down re-reads at most one minute, the server skips unchanged issues. */
export function jqlDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new ConnectorError("The cursor of the last run is invalid; please clear it by creating the source again.");
  }
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${String(date.getUTCFullYear())}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

export const jiraConnector: Connector = {
  manifest: jiraManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const base = normalizeBaseUrl(settings.baseUrl, "Jira address");
    const auth = { authorization: basicAuth(settings.email, settings.apiToken) };
    const requirementTypes = new Set(listOf(settings.requirementTypes ?? "Story, Requirement").map((type) => type.toLowerCase()));
    const limit = takeLimit(ctx);
    const jql = buildJql(settings.jql, ctx.cursor);
    let token: string | undefined;
    let delivered = 0;
    let cursor = ctx.cursor;
    let more: boolean;
    for (;;) {
      const response: z.output<typeof SearchResponse> = await fetchJson(ctx, `${base.href}/rest/api/3/search/jql`, SearchResponse, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ jql, fields: FIELDS, maxResults: Math.min(PAGE_SIZE, limit - delivered), ...(token === undefined ? {} : { nextPageToken: token }) }),
      });
      for (const issue of response.issues) {
        const document = toDocument(base, issue, requirementTypes);
        yield document;
        delivered += 1;
        cursor = document.updatedAt ?? cursor;
      }
      token = response.nextPageToken;
      more = token !== undefined && response.isLast !== true;
      if (!more || delivered >= limit) {
        break;
      }
    }
    return { cursor, complete: ctx.cursor === null && !more };
  },

  async fetchOne(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const base = normalizeBaseUrl(settings.baseUrl, "Jira address");
    const auth = { authorization: basicAuth(settings.email, settings.apiToken) };
    const response = await fetchJson(ctx, `${base.href}/rest/api/3/search/jql`, SearchResponse, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ jql: `key = "${externalId.replace(/[^A-Za-z0-9-]/g, "")}"`, fields: FIELDS, maxResults: 1 }),
    });
    const issue = response.issues[0];
    return issue === undefined ? null : toDocument(base, issue, new Set(listOf(settings.requirementTypes ?? "Story, Requirement").map((type) => type.toLowerCase())));
  },
};

function toDocument(base: BaseUrl, issue: z.output<typeof Issue>, requirementTypes: ReadonlySet<string>): ConnectorDocument {
  const fields = issue.fields;
  const type = fields.issuetype?.name;
  const status = fields.status?.name;
  const description = adfToText(fields.description);
  const lines = [`# ${issue.key}: ${fields.summary}`, "", [type === undefined ? undefined : `**Type:** ${type}`, status === undefined ? undefined : `**Status:** ${status}`, fields.priority?.name === undefined ? undefined : `**Priority:** ${fields.priority.name}`].filter((part) => part !== undefined).join(" · ")];
  lines.push("", description === "" ? "_No description._" : description);
  const links = fields.issuelinks.flatMap((link) => {
    const other = link.outwardIssue?.key ?? link.inwardIssue?.key;
    const label = link.outwardIssue === undefined ? link.type?.inward : link.type?.outward;
    return other === undefined ? [] : [{ kind: "issue", target: other, ...(label === undefined ? {} : { title: label }), url: `${base.href}/browse/${other}` }];
  });
  if (fields.parent?.key !== undefined) {
    links.push({ kind: "issue", target: fields.parent.key, title: "parent", url: `${base.href}/browse/${fields.parent.key}` });
  }
  return {
    externalId: issue.key,
    title: `${issue.key}: ${fields.summary}`.slice(0, 500),
    url: `${base.href}/browse/${issue.key}`,
    updatedAt: fields.updated === undefined ? null : new Date(fields.updated).toISOString(),
    mime: "text/markdown",
    content: lines.join("\n").slice(0, 399_000),
    metadata: {
      links,
      labels: fields.labels,
      requirementHint: type !== undefined && requirementTypes.has(type.toLowerCase()),
      extra: { ...(type === undefined ? {} : { issueType: type }), ...(status === undefined ? {} : { status }), ...(fields.project?.key === undefined ? {} : { project: fields.project.key }) },
    },
    deleted: false,
  };
}
