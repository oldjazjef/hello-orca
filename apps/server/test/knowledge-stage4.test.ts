import type { KnowledgeHealthCounts } from "@orca/protocol";
import { asOfDate, CreateAccessTokenRequest, redactSecrets } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import type { KnowledgeEntryRow } from "../src/db/schema.js";
import { resolveProject } from "../src/external/external-knowledge.service.js";
import { reciprocalRankFusion } from "../src/knowledge/knowledge-fusion.js";
import { healthComponents, healthScore } from "../src/knowledge/knowledge-health.js";
import { entryAsOf, type HistoryStep, matchesText } from "../src/knowledge/knowledge-time-travel.js";
import { buildVault, type VaultEntry, vaultName } from "../src/knowledge/knowledge-vault.js";

describe("reciprocalRankFusion", () => {
  it("adds 1/(k+rank) per list, so an ID found by both wins", () => {
    const fused = reciprocalRankFusion([["a", "b", "c"], ["c", "d"]], 60);
    expect(fused.map((item) => item.id)).toEqual(["c", "a", "b", "d"]);
    expect(fused[0]?.score).toBeCloseTo(1 / 63 + 1 / 61, 12);
  });

  it("keeps the first list's order on ties, counts a repeated ID once and handles empty lists", () => {
    expect(reciprocalRankFusion([["a"], ["b"]]).map((item) => item.id)).toEqual(["a", "b"]);
    expect(reciprocalRankFusion([["a", "a"]], 1)).toEqual([{ id: "a", score: 0.5 }]);
    expect(reciprocalRankFusion([[], []])).toEqual([]);
  });
});

const counts = (over: Partial<KnowledgeHealthCounts>): KnowledgeHealthCounts => ({
  entries: 10,
  approved: 10,
  proposed: 0,
  outdated: 0,
  contradictions: 0,
  stale: 0,
  gaps: 0,
  requirements: 0,
  coveredRequirements: 0,
  ...over,
});

describe("knowledge health score", () => {
  it("is 100 for a clean base and null for an empty one", () => {
    expect(healthScore(counts({}))).toBe(100);
    expect(healthScore(counts({ entries: 0, approved: 0 }))).toBeNull();
  });

  it("weighs the parts and leaves out coverage without requirements", () => {
    const sample = counts({ approved: 6, proposed: 2, outdated: 2, contradictions: 1, stale: 2, gaps: 4, requirements: 2, coveredRequirements: 1 });
    // review 6/8, freshness 0.8, consistency 0.8, currency 0.75, completeness 0.5, coverage 0.5
    expect(healthScore(sample)).toBe(Math.round(25 * 0.75 + 20 * 0.8 + 15 * 0.8 + 15 * 0.75 + 15 * 0.5 + 10 * 0.5));
    const none = healthComponents(counts({})).find((part) => part.name === "coverage");
    expect(none?.value).toBeNull();
    expect(healthScore(counts({ approved: 0, proposed: 10 }))).toBe(Math.round((100 * 65) / 90));
  });

  it("never leaves 0 to 100", () => {
    expect(healthScore(counts({ approved: 0, proposed: 1, entries: 1, outdated: 5, contradictions: 9, stale: 5, gaps: 5, requirements: 1 }))).toBe(0);
  });
});

const created = new Date("2026-01-01T00:00:00Z");
const row: Omit<KnowledgeEntryRow, "search"> = {
  id: "e1",
  baseId: "b1",
  kind: "rule",
  status: "outdated",
  title: "Third title",
  body: "Third body",
  tags: ["b"],
  confidence: null,
  confidentiality: "normal",
  validFrom: null,
  validUntil: null,
  supersededBy: null,
  createdByKind: "user",
  createdByUserId: null,
  createdByJobId: null,
  createdByName: "Ada",
  createdAt: created,
  updatedAt: new Date("2026-05-01T00:00:00Z"),
  flaggedReason: null,
  flaggedAt: null,
  maintenanceCheckedAt: null,
};
const step = (at: string, action: HistoryStep["action"], snapshot: Record<string, unknown> | null, note: string | null = null): HistoryStep => ({ at: new Date(at), action, snapshot, note });
const history: HistoryStep[] = [
  step("2026-01-01T00:00:00Z", "created", { status: "proposed", kind: "rule" }),
  step("2026-02-01T00:00:00Z", "approved", { from: "proposed" }),
  step("2026-03-01T00:00:00Z", "edited", { changed: ["title", "body"], before: { title: "First title", body: "First body" } }),
  step("2026-03-15T00:00:00Z", "flagged", { replacementId: null }, "Source changed"),
  step("2026-04-01T00:00:00Z", "edited", { changed: ["title", "tags"], before: { title: "Second title", tags: ["a"] } }),
  step("2026-05-01T00:00:00Z", "status_changed", { from: "approved", to: "outdated" }),
];

describe("entryAsOf", () => {
  const at = (moment: string) => entryAsOf(row, history, new Date(moment));

  it("does not exist before it was created", () => {
    expect(at("2025-12-31T00:00:00Z")).toBeUndefined();
  });

  it("replays status and undoes later edits", () => {
    expect(at("2026-01-15T00:00:00Z")).toMatchObject({ status: "proposed", title: "First title", body: "First body", tags: ["a"], updatedAt: created });
    expect(at("2026-02-15T00:00:00Z")).toMatchObject({ status: "approved", title: "First title" });
    expect(at("2026-03-02T00:00:00Z")).toMatchObject({ title: "Second title", body: "Third body", flaggedAt: null });
    expect(at("2026-06-01T00:00:00Z")).toMatchObject({ status: "outdated", title: "Third title", tags: ["b"] });
  });

  it("shows a maintenance flag until the next edit", () => {
    expect(at("2026-03-20T00:00:00Z")?.flaggedReason).toBe("Source changed");
    expect(at("2026-04-02T00:00:00Z")?.flaggedAt).toBeNull();
  });

  it("searches the past by words", () => {
    expect(matchesText({ title: "Use EUR", body: "Prices in euros", tags: ["money"] }, "eur money")).toBe(true);
    expect(matchesText({ title: "Use EUR", body: "", tags: [] }, "dollar")).toBe(false);
  });

  it("means the end of a day for a date", () => {
    expect(asOfDate("2026-03-01").toISOString()).toBe("2026-03-01T23:59:59.999Z");
    expect(asOfDate("2026-03-01T10:00:00.000Z").toISOString()).toBe("2026-03-01T10:00:00.000Z");
  });
});

const entry = (id: string, title: string, over: Partial<VaultEntry> = {}): VaultEntry => ({
  id,
  kind: "rule",
  status: "approved",
  title,
  body: "Body",
  tags: ["money", "two words"],
  confidentiality: "normal",
  scope: "project",
  validFrom: null,
  validUntil: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-02-01T00:00:00.000Z",
  sources: [{ kind: "repo_file", ref: "app/README.md:3", url: null }],
  ...over,
});

describe("Obsidian vault", () => {
  it("makes safe, unique file names", () => {
    expect(vaultName('A/B: "C" [D] #1|2^')).toBe("A B C D 1 2");
    expect(vaultName("...")).toBe("Entry");
    expect(vaultName("x".repeat(200))).toHaveLength(80);
  });

  it("writes frontmatter, wikilinks and an index", () => {
    const files = buildVault([entry("1", "Use EUR"), entry("2", "use eur", { kind: "decision", status: "proposed" }), entry("3", "Index")], [{ from: "2", to: "1", kind: "justifies" }], "Shop", new Date("2026-03-01T00:00:00Z"));
    expect(files.map((file) => file.path)).toEqual(["index.md", "Rules/Index (2).md", "Decisions/use eur.md", "Rules/Use EUR (2).md"]);
    const rule = files.find((file) => file.path === "Rules/Use EUR (2).md")?.content ?? "";
    expect(rule.startsWith('---\nid: "1"\nkind: rule\nstatus: approved\n')).toBe(true);
    expect(rule).toContain('tags: ["money","two-words"]');
    expect(rule).toContain('  - "repo_file: app/README.md:3"');
    expect(rule).toContain("## Relations\n\n- ← justifies from [[use eur]]");
    expect(files.find((file) => file.path === "Decisions/use eur.md")?.content).toContain("- justifies → [[Use EUR (2)]]");
    expect(files[0]?.content).toContain("- [[use eur]] (proposed)");
  });
});

describe("access token rules", () => {
  it("needs a project unless all projects are chosen", () => {
    expect(CreateAccessTokenRequest.safeParse({ name: "x", allProjects: false }).success).toBe(false);
    expect(CreateAccessTokenRequest.parse({ name: " x ", allProjects: true })).toMatchObject({ name: "x", scope: "read", expiresInDays: 90 });
  });

  it("finds a project by ID, qualified or unique name", () => {
    const projects = [
      { id: "11111111-1111-4111-8111-111111111111", name: "Shop", workspaceId: "w1", workspaceName: "Acme" },
      { id: "22222222-2222-4222-8222-222222222222", name: "Shop", workspaceId: "w2", workspaceName: "Beta" },
    ];
    expect(resolveProject(projects, "beta/shop").workspaceId).toBe("w2");
    expect(resolveProject(projects, projects[0]?.id ?? "").workspaceId).toBe("w1");
    expect(() => resolveProject(projects, "Shop")).toThrow(/Several projects/);
    expect(() => resolveProject(projects, "Game")).toThrow(/Unknown project/);
  });

  it("redacts access tokens from knowledge texts", () => {
    expect(redactSecrets(`use orca_pat_${"a".repeat(43)} here`).text).toBe("use [redacted] here");
  });
});
