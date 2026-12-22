import {
  AgentToolCall,
  AgentToolName,
  BulkApproveKnowledgeRequest,
  ChatActivityResponse,
  CreateKnowledgeEntryRequest,
  DEFAULT_KNOWLEDGE_SETTINGS,
  KNOWLEDGE_REDACTED,
  KnowledgeBriefing,
  KnowledgeChangedEvent,
  KnowledgeProposeInput,
  KnowledgeSettings,
  ListKnowledgeQuery,
  ProjectEvent,
  RejectKnowledgeRequest,
  UpdateKnowledgeEntryRequest,
  UpdateKnowledgeSettingsRequest,
  isCoordinatorToolName,
  knowledgeBriefText,
  redactSecrets,
} from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { contentText, decisionRef } from "../src/knowledge/knowledge-references.service.js";
import { isEntryExternal, isEntryVisible, isTrustedSource, mayReview, NO_SHARING, sharesWith, type EntryPlacement, type KnowledgeViewer } from "../src/knowledge/knowledge-visibility.js";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const OTHER_WORKSPACE = "22222222-2222-4222-8222-222222222222";
const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("redactSecrets", () => {
  it.each([
    ["OpenAI style key", "Use sk-proj-abcdefghijklmnopqrstuvwxyz123456 for it", "API key"],
    ["classic sk key", "key sk-abcdefghijklmnopqrstuvwx", "API key"],
    ["GitHub token", "token ghp_abcdefghijklmnopqrstuvwxyz0123456789", "GitHub token"],
    ["GitHub fine-grained token", "github_pat_11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789", "GitHub fine-grained token"],
    ["AWS access key", "AWS key AKIAIOSFODNN7EXAMPLE here", "AWS access key"],
    ["JWT", "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk ok", "JWT"],
    ["private key", "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----", "private key"],
    ["password assignment", "set password=hunter2hunter2 in the env", "credential assignment"],
    ["token assignment", "config: api_token: abcDEF123456", "credential assignment"],
    ["bearer", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123", "bearer token"],
  ])("replaces a %s", (_name, text, kind) => {
    const result = redactSecrets(text);
    expect(result.text).toContain(KNOWLEDGE_REDACTED);
    expect(result.found).toContain(kind);
    expect(result.text).not.toMatch(/hunter2hunter2|abcdefghijklmnopqrstuvwx|AKIAIOSFODNN7EXAMPLE|MIIEowIBAAKCAQEA|abcDEF123456|dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk/);
  });

  it("keeps the name of an assignment and the rest of the text", () => {
    expect(redactSecrets("Set password=hunter2hunter2 before you start.").text).toBe("Set password=[redacted] before you start.");
    expect(redactSecrets("token: abcdef123456").text).toBe("token: [redacted]");
  });

  it("leaves harmless text alone", () => {
    for (const text of ["We use the sk-8 sizing system.", "max_tokens: 4096", "The token bucket allows 10 requests.", "password policy: at least 12 characters", "Use `pnpm test` before you push."]) {
      expect(redactSecrets(text)).toEqual({ text, found: [] });
    }
  });

  it("is idempotent and lists each kind once", () => {
    const first = redactSecrets("a ghp_abcdefghijklmnopqrstuvwxyz0123456789 b ghp_zyxwvutsrqponmlkjihgfedcba9876543210 password=secretsecret");
    expect(first.found).toEqual(["GitHub token", "credential assignment"]);
    expect(redactSecrets(first.text)).toEqual({ text: first.text, found: [] });
  });
});

describe("visibility rules", () => {
  const viewer: KnowledgeViewer = { projectId: PROJECT_A, workspaceId: WORKSPACE, agent: false };
  const entry = (overrides: Partial<EntryPlacement>): EntryPlacement => ({ scope: "project", projectId: PROJECT_A, workspaceId: WORKSPACE, confidentiality: "normal", status: "approved", ...overrides });

  it("shows a project its own base, even project_only", () => {
    expect(isEntryVisible(entry({}), viewer)).toBe(true);
    expect(isEntryVisible(entry({ confidentiality: "project_only" }), viewer)).toBe(true);
  });

  it("shows the workspace and instance bases, but never project_only entries of them", () => {
    expect(isEntryVisible(entry({ scope: "workspace", projectId: null }), viewer)).toBe(true);
    expect(isEntryVisible(entry({ scope: "instance", projectId: null, workspaceId: null }), viewer)).toBe(true);
    expect(isEntryVisible(entry({ scope: "workspace", projectId: null, confidentiality: "project_only" }), viewer)).toBe(false);
    expect(isEntryVisible(entry({ scope: "instance", projectId: null, workspaceId: null, confidentiality: "project_only" }), viewer)).toBe(false);
  });

  it("hides the workspace base of another workspace", () => {
    expect(isEntryVisible(entry({ scope: "workspace", projectId: null, workspaceId: OTHER_WORKSPACE }), viewer)).toBe(false);
  });

  it("hides other projects by default", () => {
    expect(isEntryVisible(entry({ projectId: PROJECT_B }), viewer)).toBe(false);
    expect(isEntryVisible(entry({ projectId: PROJECT_B }), viewer, NO_SHARING)).toBe(false);
  });

  it("shows another project of the workspace only if it shares with this one", () => {
    expect(isEntryVisible(entry({ projectId: PROJECT_B }), viewer, { shareWith: "all", shareProjectIds: [] })).toBe(true);
    expect(isEntryVisible(entry({ projectId: PROJECT_B }), viewer, { shareWith: "selected", shareProjectIds: [PROJECT_A] })).toBe(true);
    expect(isEntryVisible(entry({ projectId: PROJECT_B }), viewer, { shareWith: "selected", shareProjectIds: [PROJECT_C] })).toBe(false);
    expect(isEntryVisible(entry({ projectId: PROJECT_B }), viewer, { shareWith: "none", shareProjectIds: [PROJECT_A] })).toBe(false);
  });

  it("never lets project_only entries or other workspaces through, whatever is shared", () => {
    const sharing = { shareWith: "all", shareProjectIds: [] } as const;
    expect(isEntryVisible(entry({ projectId: PROJECT_B, confidentiality: "project_only" }), viewer, sharing)).toBe(false);
    expect(isEntryVisible(entry({ projectId: PROJECT_B, workspaceId: OTHER_WORKSPACE }), viewer, sharing)).toBe(false);
    expect(isEntryVisible(entry({ projectId: PROJECT_B, confidentiality: "no_external" }), viewer, sharing)).toBe(true);
  });

  it("hides rejected entries from agents only", () => {
    expect(isEntryVisible(entry({ status: "rejected" }), viewer)).toBe(true);
    expect(isEntryVisible(entry({ status: "rejected" }), { ...viewer, agent: true })).toBe(false);
  });

  it("knows who may leave the project (external)", () => {
    expect(isEntryExternal({ status: "approved", confidentiality: "normal" })).toBe(true);
    expect(isEntryExternal({ status: "approved", confidentiality: "no_external" })).toBe(false);
    expect(isEntryExternal({ status: "proposed", confidentiality: "normal" })).toBe(false);
  });

  it("sharesWith follows the settings", () => {
    expect(sharesWith(NO_SHARING, PROJECT_A)).toBe(false);
    expect(sharesWith({ shareWith: "selected", shareProjectIds: [PROJECT_A] }, PROJECT_A)).toBe(true);
  });
});

describe("review and trust", () => {
  it("lets owners and admins review by default and everybody with the members setting", () => {
    expect(mayReview("owner_admin", "owner")).toBe(true);
    expect(mayReview("owner_admin", "admin")).toBe(true);
    expect(mayReview("owner_admin", "member")).toBe(false);
    expect(mayReview("members", "member")).toBe(true);
  });

  it("trusts chat messages only from owners and admins, other kinds by the list", () => {
    const trusted = DEFAULT_KNOWLEDGE_SETTINGS.trustedSources;
    expect(isTrustedSource(trusted, "repo_file")).toBe(true);
    expect(isTrustedSource(trusted, "human_answer")).toBe(true);
    expect(isTrustedSource(trusted, "job")).toBe(false);
    expect(isTrustedSource(trusted, "chat_message")).toBe(false);
    expect(isTrustedSource(trusted, "chat_message", { authorIsManager: true })).toBe(true);
    expect(isTrustedSource(["repo_file"], "chat_message", { authorIsManager: true })).toBe(false);
  });
});

describe("knowledge protocol", () => {
  it("has safe defaults: share with nobody, silent, owners and admins review, reviews wait on you", () => {
    expect(KnowledgeSettings.parse(DEFAULT_KNOWLEDGE_SETTINGS)).toEqual({
      proactivity: "silent",
      trustedSources: ["repo_file", "human_answer", "chat_message"],
      reviewers: "owner_admin",
      shareWith: "none",
      shareProjectIds: [],
      reviewCountsAsWaiting: true,
      lastScan: null,
      maxHints: 3,
      suppressedEntryIds: [],
    });
  });

  it("validates requests", () => {
    expect(CreateKnowledgeEntryRequest.parse({ kind: "rule", title: "  Use pnpm  " })).toMatchObject({ title: "Use pnpm", body: "", tags: [], confidentiality: "normal", sources: [] });
    expect(CreateKnowledgeEntryRequest.safeParse({ kind: "rule", title: "x", confidence: 1.5 }).success).toBe(false);
    expect(CreateKnowledgeEntryRequest.safeParse({ kind: "opinion", title: "x" }).success).toBe(false);
    expect(UpdateKnowledgeEntryRequest.safeParse({}).success).toBe(false);
    expect(UpdateKnowledgeEntryRequest.safeParse({ status: "rejected" }).success).toBe(false);
    expect(RejectKnowledgeRequest.safeParse({ reason: " " }).success).toBe(false);
    expect(BulkApproveKnowledgeRequest.safeParse({ ids: [] }).success).toBe(false);
    expect(UpdateKnowledgeSettingsRequest.safeParse({}).success).toBe(false);
    expect(UpdateKnowledgeSettingsRequest.safeParse({ proactivity: "loud" }).success).toBe(false);
    expect(ListKnowledgeQuery.parse({})).toEqual({ scope: "all", limit: 30, offset: 0 });
    expect(ListKnowledgeQuery.parse({ limit: "5", offset: "10", status: "proposed" })).toMatchObject({ limit: 5, offset: 10, status: "proposed" });
  });

  it("knows the knowledge tools as ordinary agent tools (not reserved for the coordinator)", () => {
    for (const tool of ["knowledge_search", "knowledge_get", "knowledge_related", "knowledge_rules", "knowledge_propose"] as const) {
      expect(AgentToolName.options).toContain(tool);
      expect(isCoordinatorToolName(tool)).toBe(false);
    }
    expect(AgentToolCall.parse({ tool: "knowledge_search", input: { query: "pnpm" } })).toMatchObject({ input: { limit: 10 } });
    expect(KnowledgeProposeInput.parse({ kind: "fact", title: "t", body: "b" })).toMatchObject({ sourceKind: "job" });
    expect(KnowledgeProposeInput.safeParse({ kind: "fact", title: "t", body: "b", sourceKind: "manual" }).success).toBe(false);
    expect(KnowledgeProposeInput.safeParse({ kind: "fact", title: "t", body: "" }).success).toBe(false);
  });

  it("has a realtime event and the review count in the chat activity", () => {
    expect(ProjectEvent.parse({ type: "knowledgeChanged", projectId: PROJECT_A })).toEqual({ type: "knowledgeChanged", projectId: PROJECT_A });
    expect(KnowledgeChangedEvent.safeParse({ type: "knowledgeChanged" }).success).toBe(false);
    expect(ChatActivityResponse.parse({ activity: [] })).toEqual({ activity: [], knowledgeReview: [] });
    expect(ChatActivityResponse.parse({ activity: [], knowledgeReview: [{ projectId: PROJECT_A, count: 2 }] }).knowledgeReview).toEqual([{ projectId: PROJECT_A, count: 2 }]);
  });

  it("carries the briefing for the host", () => {
    expect(KnowledgeBriefing.parse({ proactivity: "ask", rules: [{ id: PROJECT_A, title: "Use pnpm", body: "Never npm." }] }).rules).toHaveLength(1);
    expect(KnowledgeBriefing.safeParse({ proactivity: "off", rules: new Array(21).fill({ id: PROJECT_A, title: "t", body: "b" }) }).success).toBe(false);
  });

  it("shows uncertain entries as uncertain, with their sources", () => {
    const text = knowledgeBriefText({ id: PROJECT_A, kind: "rule", status: "proposed", uncertain: true, scope: "project", title: "Use pnpm", body: "Never npm.", tags: [], confidence: null, sources: [{ kind: "repo_file", ref: "web/CLAUDE.md:3", url: null }] });
    expect(text).toContain(`[${PROJECT_A}] rule: Use pnpm (UNCERTAIN`);
    expect(text).toContain("repo_file:web/CLAUDE.md:3");
  });
});

describe("reference sync texts", () => {
  it("builds stable decision refs and entry texts from a sheet", () => {
    expect(decisionRef("mira", "2026-01-01T00:00:00.000Z", "No hat")).toBe(decisionRef("mira", "2026-01-01T00:00:00.000Z", "No hat"));
    expect(decisionRef("mira", "2026-01-01T00:00:00.000Z", "No hat")).not.toBe(decisionRef("mira", "2026-01-01T00:00:00.000Z", "Red hair"));
    expect(decisionRef("mira", "a", "b")).toMatch(/^mira#[0-9a-f]{12}$/);
    const text = contentText({ version: 1, name: "Mira", kind: "character", description: "Mage.", context: "Main figure.", traits: ["red hair"], decisions: [], palette: ["#ff0000"], promptTemplate: "", linkedFiles: [], history: [] });
    expect(text).toBe("Mage.\n\nMain figure.\n\nFixed rules:\n- red hair\n\nPalette: #ff0000");
  });
});
