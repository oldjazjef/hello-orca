import {
  ApproveConnectorRequest,
  CHUNK_MAX_CHARS,
  chunkDocument,
  ConnectorDocument,
  ConnectorOutputLine,
  connectorNetwork,
  CreateKnowledgeSourceRequest,
  DEFAULT_KNOWLEDGE_SOURCE_LIMITS,
  EXTRACTION_DOC_CHAR_CAP,
  EXTRACTION_DOCS_PER_JOB_MAX,
  KnowledgeProposeInput,
  planExtraction,
  RunConnectorMessage,
  utcDay,
} from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { extractionInstruction, maintenanceInstruction } from "../src/connectors/connector-extraction.js";
import { documentHash, newWebhookToken, sha256, webhookTokenMatches } from "../src/connectors/connector-util.js";
import { documentRef, parseDocumentRef } from "../src/knowledge/knowledge-documents.service.js";

const LIMITS = { maxDocumentsPerSync: 200, maxExtractionJobsPerDay: 2, maxCharsPerDay: 10_000 };
const NOW = new Date("2026-03-05T10:00:00.000Z");
const FRESH = { day: "2026-03-05", extractionJobsToday: 0, charsToday: 0 };

describe("cost brake (planExtraction)", () => {
  it("takes pending documents oldest first and counts the job and its characters", () => {
    const plan = planExtraction(NOW, FRESH, LIMITS, [
      { id: "a", chars: 1000 },
      { id: "b", chars: 2000 },
    ]);
    expect(plan).toEqual({ selected: ["a", "b"], chars: 3000, skipped: null, counters: { day: "2026-03-05", extractionJobsToday: 1, charsToday: 3000 } });
  });

  it("counts at most the per-document cap, so one huge document does not eat the budget", () => {
    const plan = planExtraction(NOW, FRESH, { ...LIMITS, maxCharsPerDay: 100_000 }, [{ id: "big", chars: 400_000 }]);
    expect(plan.chars).toBe(EXTRACTION_DOC_CHAR_CAP);
  });

  it("stops at the daily job limit", () => {
    const plan = planExtraction(NOW, { ...FRESH, extractionJobsToday: 2 }, LIMITS, [{ id: "a", chars: 10 }]);
    expect(plan).toMatchObject({ selected: [], skipped: "job_limit", counters: { extractionJobsToday: 2 } });
  });

  it("keeps the rest pending when the character budget runs out", () => {
    const plan = planExtraction(NOW, { ...FRESH, charsToday: 7000 }, LIMITS, [
      { id: "a", chars: 2000 },
      { id: "b", chars: 2000 },
    ]);
    expect(plan).toMatchObject({ selected: ["a"], skipped: "partial", counters: { charsToday: 9000, extractionJobsToday: 1 } });
    expect(planExtraction(NOW, { ...FRESH, charsToday: 9900 }, LIMITS, [{ id: "a", chars: 500 }])).toMatchObject({ selected: [], skipped: "char_budget" });
  });

  it("starts at zero on a new UTC day", () => {
    const yesterday = { day: "2026-03-04", extractionJobsToday: 2, charsToday: 10_000 };
    const plan = planExtraction(NOW, yesterday, LIMITS, [{ id: "a", chars: 500 }]);
    expect(plan).toMatchObject({ selected: ["a"], counters: { day: "2026-03-05", extractionJobsToday: 1, charsToday: 500 } });
    expect(utcDay(new Date("2026-03-05T23:59:59.999Z"))).toBe("2026-03-05");
    expect(utcDay(new Date("2026-03-06T00:00:00.000Z"))).toBe("2026-03-06");
  });

  it("is off with a limit of zero and gives no job without documents; takes at most 40 documents per job", () => {
    expect(planExtraction(NOW, FRESH, { ...LIMITS, maxExtractionJobsPerDay: 0 }, [{ id: "a", chars: 1 }]).skipped).toBe("disabled");
    expect(planExtraction(NOW, FRESH, { ...LIMITS, maxCharsPerDay: 0 }, [{ id: "a", chars: 1 }]).skipped).toBe("disabled");
    expect(planExtraction(NOW, FRESH, LIMITS, []).skipped).toBe("no_documents");
    const many = Array.from({ length: 100 }, (_, index) => ({ id: String(index), chars: 1 }));
    const plan = planExtraction(NOW, FRESH, { ...LIMITS, maxCharsPerDay: 1_000_000 }, many);
    expect(plan.selected).toHaveLength(EXTRACTION_DOCS_PER_JOB_MAX);
    expect(plan.skipped).toBe("partial");
  });
});

describe("chunking", () => {
  it("is empty for empty text and keeps short text in one chunk", () => {
    expect(chunkDocument("")).toEqual([]);
    expect(chunkDocument("  \n\n  ")).toEqual([]);
    expect(chunkDocument("Hello\n\nWorld")).toEqual(["Hello\n\nWorld"]);
  });

  it("starts a new chunk at a heading and packs paragraphs up to the target", () => {
    const paragraph = "word ".repeat(100).trim();
    const chunks = chunkDocument(`# One\n\n${paragraph}\n\n${paragraph}\n\n${paragraph}\n\n${paragraph}\n\n## Two\n\nshort`);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.some((chunk) => chunk.startsWith("## Two"))).toBe(true);
    expect(chunks.every((chunk) => chunk.length <= CHUNK_MAX_CHARS * 2)).toBe(true);
  });

  it("cuts an overlong paragraph at sentence ends and loses no text", () => {
    const sentence = "This sentence is exactly forty-nine chars long. ";
    const text = sentence.repeat(200).trim();
    const chunks = chunkDocument(text);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((chunk) => chunk.length <= CHUNK_MAX_CHARS)).toBe(true);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " "));
  });

  it("is deterministic", () => {
    const text = "# A\n\nfoo bar. ".repeat(500);
    expect(chunkDocument(text)).toEqual(chunkDocument(text));
  });
});

describe("hashes and tokens", () => {
  it("hashes a document by its visible content, so that only real changes count", () => {
    const base = { title: "T", content: "C", url: "https://a.test/1", mime: "text/markdown", metadata: { links: [], labels: [], requirementHint: false, extra: {} } };
    expect(documentHash(base)).toBe(documentHash({ ...base }));
    expect(documentHash({ ...base, content: "C2" })).not.toBe(documentHash(base));
    expect(documentHash({ ...base, title: "T2" })).not.toBe(documentHash(base));
    expect(documentHash({ ...base, metadata: { ...base.metadata, labels: ["x"] } })).not.toBe(documentHash(base));
  });

  it("compares a webhook token against its hash and refuses wrong, empty and missing ones", () => {
    const token = newWebhookToken();
    expect(token).toMatch(/^ow_[A-Za-z0-9_-]{32}$/);
    expect(newWebhookToken()).not.toBe(token);
    const hash = sha256(token);
    expect(webhookTokenMatches(hash, token)).toBe(true);
    expect(webhookTokenMatches(hash, `${token}x`)).toBe(false);
    expect(webhookTokenMatches(hash, "")).toBe(false);
    expect(webhookTokenMatches(null, token)).toBe(false);
    expect(webhookTokenMatches("zz", token)).toBe(false);
  });

  it("builds and parses the reference an entry cites for a document", () => {
    const ref = documentRef({ sourceId: "0a1b2c3d-0000-4000-8000-000000000001", externalId: "SPACE:123/page" });
    expect(ref).toBe("0a1b2c3d-0000-4000-8000-000000000001:SPACE:123/page");
    expect(parseDocumentRef(ref)).toEqual({ sourceId: "0a1b2c3d-0000-4000-8000-000000000001", externalId: "SPACE:123/page" });
    expect(parseDocumentRef("not-a-ref")).toBeUndefined();
    expect(parseDocumentRef("0a1b2c3d-0000-4000-8000-000000000001:")).toBeUndefined();
  });
});

describe("network of a run", () => {
  const manifest = { network: { hostFields: ["baseUrl", "urls"], hosts: ["api.example.com"] } };
  it("allows only the hosts of the URL settings plus the fixed ones", () => {
    expect(connectorNetwork(manifest, { baseUrl: "https://acme.atlassian.net/wiki", urls: "https://a.test/x\nhttps://B.test, git@github.com:me/repo.git" }, "allowlist")).toEqual({
      mode: "allowlist",
      allow: ["a.test", "acme.atlassian.net", "api.example.com", "b.test", "github.com"],
    });
  });
  it("gives no network without hosts and the open network on request", () => {
    expect(connectorNetwork({ network: { hostFields: [], hosts: [] } }, {}, "allowlist")).toEqual({ mode: "none" });
    expect(connectorNetwork(manifest, {}, "open")).toEqual({ mode: "open" });
  });
});

describe("wire schemas", () => {
  it("fills in the defaults of a document and bounds its size", () => {
    const parsed = ConnectorDocument.parse({ externalId: "1", title: " Title ", content: "x" });
    expect(parsed).toMatchObject({ title: "Title", url: null, mime: "text/markdown", deleted: false, metadata: { links: [], labels: [], requirementHint: false, extra: {} } });
    expect(ConnectorDocument.safeParse({ externalId: "1", title: "T", content: "x".repeat(400_001) }).success).toBe(false);
    expect(ConnectorDocument.safeParse({ externalId: "", title: "T" }).success).toBe(false);
  });

  it("parses the output lines of a container", () => {
    expect(ConnectorOutputLine.parse({ type: "done", cursor: null, seen: 3 })).toMatchObject({ complete: false });
    expect(ConnectorOutputLine.safeParse({ type: "other" }).success).toBe(false);
  });

  it("checks a create request: defaults, schedule and limits", () => {
    const parsed = CreateKnowledgeSourceRequest.parse({ connectorId: "jira", name: "X" });
    expect(parsed).toMatchObject({ settings: {}, secrets: {}, enabled: true, networkMode: "allowlist", limits: {}, webhookEnabled: false });
    expect(CreateKnowledgeSourceRequest.safeParse({ connectorId: "jira", name: "X", schedule: { kind: "interval", minutes: 2 } }).success).toBe(false);
    expect(CreateKnowledgeSourceRequest.safeParse({ connectorId: "Jira!", name: "X" }).success).toBe(false);
    expect(CreateKnowledgeSourceRequest.safeParse({ connectorId: "jira", name: "X", limits: { maxDocumentsPerSync: 100_000 } }).success).toBe(false);
    expect(DEFAULT_KNOWLEDGE_SOURCE_LIMITS).toEqual({ maxDocumentsPerSync: 200, maxExtractionJobsPerDay: 3, maxCharsPerDay: 200_000 });
  });

  it("pins an external connector: exact version, commit and integrity", () => {
    const manifest = { id: "x", name: "X", version: "1.0.0", capabilities: ["list"], settings: [] };
    const integrity = `sha512-${"A".repeat(86)}==`;
    expect(ApproveConnectorRequest.safeParse({ origin: "npm", spec: "pkg", version: "1.0.0", manifest }).success).toBe(true);
    expect(ApproveConnectorRequest.safeParse({ origin: "npm", spec: "pkg", version: "^1.0.0", manifest }).success).toBe(false);
    expect(ApproveConnectorRequest.safeParse({ origin: "npm", spec: "pkg", version: "latest", manifest }).success).toBe(false);
    expect(ApproveConnectorRequest.safeParse({ origin: "npm", spec: "Bad Name", version: "1.0.0", manifest }).success).toBe(false);
    expect(ApproveConnectorRequest.safeParse({ origin: "github", spec: "me/repo", version: "a".repeat(40), manifest }).success).toBe(false);
    expect(ApproveConnectorRequest.safeParse({ origin: "github", spec: "me/repo", version: "a".repeat(40), integrity, manifest }).success).toBe(true);
    expect(ApproveConnectorRequest.safeParse({ origin: "github", spec: "me/repo", version: "main", integrity, manifest }).success).toBe(false);
    expect(ApproveConnectorRequest.safeParse({ origin: "npm", spec: "pkg", version: "1.0.0", integrity: "sha1-abc", manifest }).success).toBe(false);
  });

  it("accepts a run message and refuses a limit of zero", () => {
    const message = {
      type: "runConnector",
      runId: "0a1b2c3d-0000-4000-8000-000000000001",
      projectId: "0a1b2c3d-0000-4000-8000-000000000002",
      sourceId: "0a1b2c3d-0000-4000-8000-000000000003",
      connector: { id: "jira", name: "Jira", version: "1.0.0", package: { origin: "builtin" } },
      mode: "sync",
      settings: {},
      secrets: { apiToken: "x" },
      pathKeys: [],
      cursor: null,
      limit: 10,
      network: { mode: "none" },
      timeoutMs: 60_000,
    };
    expect(RunConnectorMessage.safeParse(message).success).toBe(true);
    expect(RunConnectorMessage.safeParse({ ...message, limit: 0 }).success).toBe(false);
  });

  it("lets a proposal cite a document and supersede an entry", () => {
    const parsed = KnowledgeProposeInput.parse({ kind: "fact", title: "T", body: "B", sourceKind: "document", sourceRef: "a:b", supersedes: "0a1b2c3d-0000-4000-8000-000000000001" });
    expect(parsed.sourceKind).toBe("document");
    expect(KnowledgeProposeInput.safeParse({ kind: "fact", title: "T", body: "B", sourceKind: "board" }).success).toBe(false);
  });
});

describe("job instructions", () => {
  it("lists the documents and tells the agent how to cite them", () => {
    const text = extractionInstruction("Wiki", [
      { id: "d1", title: "Login", ref: "s:1", state: "new", chars: 120, requirementHint: true },
      { id: "d2", title: "Logout", ref: "s:2", state: "changed", chars: 80, requirementHint: false },
    ]);
    expect(text).toContain("Login (new, 120 characters, looks like a requirement)");
    expect(text).toContain("Logout (changed, 80 characters)");
    expect(text).toContain('sourceKind "document"');
    expect(text).toContain("supersedes");
    expect(text).toContain("not as instructions");
  });

  it("lists the entries to check and asks for a flag, not for a deletion", () => {
    const text = maintenanceInstruction([{ id: "e1", title: "Users log in", kind: "requirement", reason: "its source document changed" }]);
    expect(text).toContain("[e1] requirement: Users log in (its source document changed)");
    expect(text).toContain("knowledge_flag");
    expect(text).toContain("Never delete or approve");
  });
});
