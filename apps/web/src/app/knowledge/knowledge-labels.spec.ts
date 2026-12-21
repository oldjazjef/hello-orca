import { canEditEntry, isOwnEntry, type KnowledgeRights, parseTags, scopeLabel, sourceLink } from "./knowledge-labels";
import { entryFixture, PROJECT_ID, USER_ID } from "./knowledge-test-helpers";

const BASE = { kind: "project", workspaceId: "w", projectId: PROJECT_ID } as const;
const REVIEWER: KnowledgeRights = { canCreate: true, canReview: true, canPromoteWorkspace: false, canPromoteInstance: false, userId: USER_ID };
const MEMBER: KnowledgeRights = { ...REVIEWER, canReview: false };

describe("parseTags", () => {
  it("splits at commas, trims and drops empty and duplicate tags", () => {
    expect(parseTags(" a, b ,,a,  c ")).toEqual(["a", "b", "c"]);
    expect(parseTags("")).toEqual([]);
  });
});

describe("where an entry lives", () => {
  it("knows own entries and labels the others", () => {
    const own = entryFixture();
    const shared = entryFixture({ projectId: "other" });
    const workspace = entryFixture({ scope: "workspace", projectId: null });
    expect(isOwnEntry(own, BASE)).toBe(true);
    expect(isOwnEntry(shared, BASE)).toBe(false);
    expect(isOwnEntry(workspace, { kind: "workspace", workspaceId: "w" })).toBe(true);
    expect(scopeLabel(own, BASE)).toBeUndefined();
    expect(scopeLabel(shared, BASE)).toBe("Other project");
    expect(scopeLabel(workspace, BASE)).toBe("Workspace");
  });
});

describe("canEditEntry", () => {
  it("lets reviewers change own entries only", () => {
    expect(canEditEntry(entryFixture(), BASE, REVIEWER)).toBe(true);
    expect(canEditEntry(entryFixture({ projectId: "other" }), BASE, REVIEWER)).toBe(false);
  });

  it("lets other members change only their own proposals", () => {
    expect(canEditEntry(entryFixture({ status: "proposed" }), BASE, MEMBER)).toBe(true);
    expect(canEditEntry(entryFixture({ status: "approved" }), BASE, MEMBER)).toBe(false);
    expect(canEditEntry(entryFixture({ status: "proposed", createdBy: { kind: "agent", userId: null, jobId: null, name: "Agent (job #12)" } }), BASE, MEMBER)).toBe(false);
  });
});

describe("sourceLink", () => {
  it("links chat messages, references, jobs and URLs", () => {
    const id = "00000000-0000-4000-8000-0000000000aa";
    expect(sourceLink({ kind: "chat_message", ref: id, url: null })).toEqual({ kind: "chat", messageId: id });
    expect(sourceLink({ kind: "reference", ref: "references/brand/sheet.json", url: null })).toEqual({ kind: "reference", slug: "brand" });
    expect(sourceLink({ kind: "job", ref: "#12", url: null })).toEqual({ kind: "job", jobId: null });
    expect(sourceLink({ kind: "repo_file", ref: "CLAUDE.md:12", url: "https://example.com/x" })).toEqual({ kind: "external", href: "https://example.com/x" });
    expect(sourceLink({ kind: "repo_file", ref: "CLAUDE.md:12", url: null })).toBeUndefined();
    expect(sourceLink({ kind: "manual", ref: "x", url: "javascript:alert(1)" })).toBeUndefined();
  });

  it("links a copied entry (`entry:<id>`) to that entry", () => {
    const id = "00000000-0000-4000-8000-0000000000bb";
    expect(sourceLink({ kind: "manual", ref: `entry:${id}`, url: null })).toEqual({ kind: "entry", entryId: id });
    expect(sourceLink({ kind: "manual", ref: "entry:not-an-id", url: null })).toBeUndefined();
  });
});
