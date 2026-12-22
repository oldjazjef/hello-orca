import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatActivityResponse, KnowledgeEntryDetail, KnowledgeListResponse, KnowledgeReviewCountResponse, KnowledgeSettings, type PubSubEvent, UPLOAD_HEADER } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PUBSUB, type PubSub } from "../src/realtime/pubsub.js";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";
import { createProject, postMessage } from "./work-helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";
const dataDir = mkdtempSync(join(tmpdir(), "orca-knowledge-"));
process.env["ORCA_DATA_DIR"] = dataDir;

describe.skipIf(databaseUrl === undefined)("Knowledge base (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let member: string;
  let memberId: string;
  let workspaceId: string;
  let projectId: string;
  let otherId: string;
  const events: PubSubEvent[] = [];
  let unsubscribe: (() => void) | undefined;

  beforeAll(async () => {
    server = await startServer();
    unsubscribe = server.app.get<PubSub>(PUBSUB).subscribe((event) => {
      events.push(event);
    });
  });

  afterAll(async () => {
    unsubscribe?.();
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    events.length = 0;
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
    ({ cookie: member, userId: memberId } = await registerMember(server, owner, workspaceId, "member", "mia@example.com"));
    projectId = await createProject(server, owner, workspaceId, "Game");
    otherId = await createProject(server, owner, workspaceId, "Shop");
  });

  const kb = (project = projectId) => `/api/workspaces/${workspaceId}/projects/${project}/knowledge`;

  async function create(cookie: string, body: Record<string, unknown>, project = projectId): Promise<KnowledgeEntryDetail> {
    const res = await server.request("POST", kb(project), { cookie, body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return KnowledgeEntryDetail.parse(res.body);
  }

  async function list(cookie: string, query = "", project = projectId): Promise<KnowledgeListResponse> {
    const res = await server.request("GET", `${kb(project)}${query}`, { cookie });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return KnowledgeListResponse.parse(res.body);
  }

  async function post(cookie: string, path: string, body: unknown = {}): Promise<{ status: number; detail: KnowledgeEntryDetail | undefined }> {
    const res = await server.request("POST", path, { cookie, body });
    return { status: res.status, detail: res.status < 300 ? KnowledgeEntryDetail.parse(res.body) : undefined };
  }

  async function setSettings(body: Record<string, unknown>, project = projectId): Promise<KnowledgeSettings> {
    const res = await server.request("PUT", `${kb(project)}/settings`, { cookie: owner, body });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return KnowledgeSettings.parse(res.body);
  }

  describe("entries", () => {
    it("lets an owner create an approved entry with a source, history and tags; members only propose", async () => {
      const approved = await create(owner, { kind: "rule", title: "Use pnpm", body: "Never use npm in this repo.", tags: ["tooling", "tooling", " build "], confidence: 0.9 });
      expect(approved).toMatchObject({ kind: "rule", status: "approved", scope: "project", projectId, tags: ["tooling", "build"], confidence: 0.9, confidentiality: "normal", createdBy: { kind: "user", name: "Ada Admin" } });
      expect(approved.sources.map((source) => source.kind)).toEqual(["manual"]);
      expect(approved.history.map((entry) => [entry.action, entry.actor.name])).toEqual([["created", "Ada Admin"]]);

      const proposed = await create(member, { kind: "fact", title: "The shop runs on Node 22" });
      expect(proposed).toMatchObject({ status: "proposed", createdBy: { kind: "user", userId: memberId } });
      expect(KnowledgeReviewCountResponse.parse((await server.request("GET", `${kb()}/review-count`, { cookie: owner })).body)).toEqual({ count: 1 });
      expect(events).toContainEqual({ type: "knowledgeChanged", projectId });
    });

    it("validates input and hides unknown entries and other workspaces' data", async () => {
      expect((await server.request("POST", kb(), { cookie: owner, body: { kind: "opinion", title: "x" } })).status).toBe(400);
      expect((await server.request("POST", kb(), { cookie: owner, body: { kind: "fact", title: " " } })).status).toBe(400);
      expect((await server.request("GET", `${kb()}/${crypto.randomUUID()}`, { cookie: owner })).status).toBe(404);
      expect((await server.request("GET", `${kb()}/not-a-uuid`, { cookie: owner })).status).toBe(404);
      expect((await server.request("GET", kb(), {})).status).toBe(401);
      expect((await server.request("GET", `${kb()}?limit=0`, { cookie: owner })).status).toBe(400);
    });

    it("redacts secrets on create and edit and says so in the history", async () => {
      const entry = await create(owner, {
        kind: "fact",
        title: "Deploy key ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        body: "Set password=hunter2hunter2 and use sk-abcdefghijklmnopqrstuvwxyz12.",
        sources: [{ kind: "manual", ref: "notes", excerpt: "AWS key AKIAIOSFODNN7EXAMPLE" }],
      });
      expect(entry.title).toBe("Deploy key [redacted]");
      expect(entry.body).toBe("Set password=[redacted] and use [redacted].");
      expect(entry.sources[0]?.excerpt).toBe("AWS key [redacted]");
      expect(entry.history[0]?.note).toContain("Secrets redacted: ");
      expect(JSON.stringify(entry)).not.toMatch(/hunter2hunter2|ghp_abc|AKIAIOSFODNN7EXAMPLE|sk-abc/);

      const res = await server.request("PUT", `${kb()}/${entry.id}`, { cookie: owner, body: { body: "token: abcdef123456 stays out" } });
      const edited = KnowledgeEntryDetail.parse(res.body);
      expect(edited.body).toBe("token: [redacted] stays out");
      expect(edited.history.at(-1)).toMatchObject({ action: "edited", note: "Secrets redacted: credential assignment.", snapshot: { changed: ["body"] } });
    });

    it("edits with history (before values), lets authors edit their own proposals only, and marks entries outdated", async () => {
      const mine = await create(member, { kind: "fact", title: "Maps are 64x64" });
      const edited = await server.request("PUT", `${kb()}/${mine.id}`, { cookie: member, body: { title: "Maps are 128x128", body: "Changed in v2." } });
      expect(KnowledgeEntryDetail.parse(edited.body)).toMatchObject({ title: "Maps are 128x128", status: "proposed" });
      expect(KnowledgeEntryDetail.parse(edited.body).history.at(-1)).toMatchObject({ action: "edited", snapshot: { changed: ["title", "body"], before: { title: "Maps are 64x64" } } });
      expect((await server.request("PUT", `${kb()}/${mine.id}`, { cookie: member, body: { status: "approved" } })).status).toBe(403);

      const official = await create(owner, { kind: "fact", title: "Official fact" });
      expect((await server.request("PUT", `${kb()}/${official.id}`, { cookie: member, body: { title: "Mine now" } })).status).toBe(403);
      const outdated = await server.request("PUT", `${kb()}/${official.id}`, { cookie: owner, body: { status: "outdated" } });
      expect(KnowledgeEntryDetail.parse(outdated.body)).toMatchObject({ status: "outdated" });
      expect(KnowledgeEntryDetail.parse(outdated.body).history.at(-1)).toMatchObject({ action: "status_changed", snapshot: { from: "approved", to: "outdated" } });
    });

    it("searches with full text over title, body and tags, filters and pages", async () => {
      await create(owner, { kind: "rule", title: "Deploy only on Fridays never", body: "Releases are risky at the weekend.", tags: ["release"] });
      await create(owner, { kind: "decision", title: "Use Postgres", body: "Full-text search is good enough.", tags: ["database"] });
      await create(owner, { kind: "fact", title: "Database backups run nightly", body: "At 03:00 UTC." });
      await create(member, { kind: "fact", title: "Database vacuum is manual" });

      expect((await list(owner, "?q=database")).entries.map((entry) => entry.title).sort()).toEqual(["Database backups run nightly", "Database vacuum is manual", "Use Postgres"]);
      const byBody = await list(owner, "?q=weekend");
      expect(byBody.entries.map((entry) => entry.title)).toEqual(["Deploy only on Fridays never"]);
      expect(byBody.entries[0]?.rank).toBeGreaterThan(0);
      expect((await list(owner, "?q=release")).total).toBe(1);
      expect((await list(owner, "?q=database&kind=fact")).total).toBe(2);
      expect((await list(owner, "?q=database&status=proposed")).entries.map((entry) => entry.title)).toEqual(["Database vacuum is manual"]);
      expect((await list(owner, "?q=vac")).total).toBe(1);
      expect((await list(owner, "?q=%25")).total).toBe(0);
      const page = await list(owner, "?limit=2&offset=1");
      expect(page).toMatchObject({ total: 4, limit: 2, offset: 1 });
      expect(page.entries).toHaveLength(2);
    });

    it("saves a chat message as knowledge: approved from a trusted manager, proposed otherwise", async () => {
      const fromOwner = await postMessage(server, owner, workspaceId, projectId, "We always squash merge pull requests.");
      const entry = await post(owner, `${kb()}/from-message`, { messageId: fromOwner.id, kind: "rule" });
      expect(entry.detail).toMatchObject({ kind: "rule", status: "approved", title: "We always squash merge pull requests.", body: "We always squash merge pull requests." });
      expect(entry.detail?.sources).toMatchObject([{ kind: "chat_message", ref: fromOwner.id, excerpt: "We always squash merge pull requests." }]);

      const fromMember = await postMessage(server, member, workspaceId, projectId, "Our hero is called Mira.");
      const proposed = await post(owner, `${kb()}/from-message`, { messageId: fromMember.id, title: "Hero name" });
      expect(proposed.detail).toMatchObject({ kind: "fact", status: "proposed", title: "Hero name" });

      await setSettings({ trustedSources: ["repo_file"] });
      const untrusted = await postMessage(server, owner, workspaceId, projectId, "Tabs, not spaces.");
      expect((await post(owner, `${kb()}/from-message`, { messageId: untrusted.id })).detail?.status).toBe("proposed");
      expect((await post(owner, `${kb()}/from-message`, { messageId: crypto.randomUUID() })).status).toBe(404);
    });
  });

  describe("review", () => {
    it("approves, rejects with a reason, approves with edit and keeps the history", async () => {
      const first = await create(member, { kind: "rule", title: "Always rebase" });
      const second = await create(member, { kind: "rule", title: "Never force push", body: "Draft" });
      const third = await create(member, { kind: "fact", title: "Rejected one" });

      expect((await post(member, `${kb()}/${first.id}/approve`)).status).toBe(403);
      expect((await post(member, `${kb()}/${first.id}/reject`, { reason: "no" })).status).toBe(403);

      const approved = await post(owner, `${kb()}/${first.id}/approve`);
      expect(approved.detail).toMatchObject({ status: "approved" });
      expect(approved.detail?.history.at(-1)).toMatchObject({ action: "approved", actor: { name: "Ada Admin" } });

      const withEdit = await post(owner, `${kb()}/${second.id}/approve-with-edit`, { body: "Never force push to main.", tags: ["git"] });
      expect(withEdit.detail).toMatchObject({ status: "approved", body: "Never force push to main.", tags: ["git"] });
      expect(withEdit.detail?.history.map((entry) => entry.action)).toEqual(["created", "edited", "approved"]);

      expect((await post(owner, `${kb()}/${third.id}/reject`, { reason: " " })).status).toBe(400);
      const rejected = await post(owner, `${kb()}/${third.id}/reject`, { reason: "Wrong project" });
      expect(rejected.detail).toMatchObject({ status: "rejected" });
      expect(rejected.detail?.history.at(-1)).toMatchObject({ action: "rejected", note: "Wrong project" });
      expect(KnowledgeReviewCountResponse.parse((await server.request("GET", `${kb()}/review-count`, { cookie: owner })).body)).toEqual({ count: 0 });
    });

    it("lets everybody review when the project says so", async () => {
      const proposed = await create(member, { kind: "fact", title: "Proposed" });
      await setSettings({ reviewers: "members" });
      expect((await post(member, `${kb()}/${proposed.id}/approve`)).detail?.status).toBe("approved");
      const direct = await create(member, { kind: "fact", title: "Direct" });
      expect(direct.status).toBe("approved");
      expect((await server.request("PUT", `${kb()}/settings`, { cookie: member, body: { reviewers: "owner_admin" } })).status).toBe(403);
    });

    it("bulk approves proposed entries and skips the rest", async () => {
      const a = await create(member, { kind: "fact", title: "A" });
      const b = await create(member, { kind: "fact", title: "B" });
      const done = await create(owner, { kind: "fact", title: "Done" });
      const res = await server.request("POST", `${kb()}/bulk-approve`, { cookie: owner, body: { ids: [a.id, b.id, done.id, crypto.randomUUID()] } });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ approved: 2, skipped: 2 });
      expect((await list(owner, "?status=proposed")).total).toBe(0);
      expect((await server.request("POST", `${kb()}/bulk-approve`, { cookie: member, body: { ids: [a.id] } })).status).toBe(403);
    });

    it("merges an entry into another: sources and relations move, the source is superseded", async () => {
      const keep = await create(owner, { kind: "rule", title: "Use pnpm", sources: [{ kind: "repo_file", ref: "web/CLAUDE.md:3" }] });
      const dupe = await create(member, { kind: "rule", title: "Use pnpm, not npm", sources: [{ kind: "chat_message", ref: "msg-1" }, { kind: "repo_file", ref: "web/CLAUDE.md:3" }] });
      const reason = await create(owner, { kind: "decision", title: "Lockfile is pnpm-lock" });
      await post(owner, `${kb()}/${reason.id}/edges`, { toId: dupe.id, kind: "justifies" });
      await post(owner, `${kb()}/${dupe.id}/edges`, { toId: reason.id, kind: "depends_on" });

      expect((await post(owner, `${kb()}/${dupe.id}/merge`, { intoEntryId: dupe.id })).status).toBe(400);
      expect((await post(member, `${kb()}/${dupe.id}/merge`, { intoEntryId: keep.id })).status).toBe(403);
      const merged = await post(owner, `${kb()}/${dupe.id}/merge`, { intoEntryId: keep.id });
      expect(merged.status).toBe(200);
      const target = merged.detail;
      expect(target?.id).toBe(keep.id);
      expect(target?.sources.map((source) => `${source.kind}:${source.ref}`).sort()).toEqual(["chat_message:msg-1", "repo_file:web/CLAUDE.md:3"]);
      expect(target?.edgesIn.map((edge) => [edge.kind, edge.title])).toEqual(expect.arrayContaining([["justifies", "Lockfile is pnpm-lock"]]));
      expect(target?.edgesOut.map((edge) => [edge.kind, edge.title])).toEqual(expect.arrayContaining([["depends_on", "Lockfile is pnpm-lock"], ["supersedes", "Use pnpm, not npm"]]));

      const old = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${dupe.id}`, { cookie: owner })).body);
      expect(old).toMatchObject({ status: "superseded", supersededBy: keep.id });
      expect(old.history.at(-1)).toMatchObject({ action: "merged", snapshot: { into: keep.id } });
      expect((await post(owner, `${kb()}/${dupe.id}/approve`)).status).toBe(409);
    });

    it("adds and removes relations (both directions with titles), no duplicates, no self loops", async () => {
      const decision = await create(owner, { kind: "decision", title: "Use Postgres" });
      const rule = await create(owner, { kind: "rule", title: "No pgvector in CI" });
      expect((await post(owner, `${kb()}/${rule.id}/edges`, { toId: rule.id, kind: "similar_to" })).status).toBe(400);
      expect((await post(owner, `${kb()}/${rule.id}/edges`, { toId: crypto.randomUUID(), kind: "similar_to" })).status).toBe(404);
      const linked = await post(owner, `${kb()}/${rule.id}/edges`, { toId: decision.id, kind: "implements" });
      expect(linked.detail?.edgesOut).toMatchObject([{ kind: "implements", entryId: decision.id, title: "Use Postgres", entryKind: "decision", entryStatus: "approved" }]);
      await post(owner, `${kb()}/${rule.id}/edges`, { toId: decision.id, kind: "implements" });
      const other = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${decision.id}`, { cookie: owner })).body);
      expect(other.edgesIn).toMatchObject([{ kind: "implements", entryId: rule.id, title: "No pgvector in CI" }]);
      expect(other.edgesIn).toHaveLength(1);
      expect((await post(member, `${kb()}/${rule.id}/edges`, { toId: decision.id, kind: "concerns" })).status).toBe(403);

      const edgeId = linked.detail?.edgesOut[0]?.edgeId ?? "";
      const removed = await server.request("DELETE", `${kb()}/${rule.id}/edges/${edgeId}`, { cookie: owner });
      expect(KnowledgeEntryDetail.parse(removed.body).edgesOut).toEqual([]);
      expect((await server.request("DELETE", `${kb()}/${rule.id}/edges/${edgeId}`, { cookie: owner })).status).toBe(404);
    });

    it("counts proposals as waiting on you unless the project turns it off", async () => {
      await create(member, { kind: "fact", title: "A" });
      await create(member, { kind: "fact", title: "B" });
      const activity = async () => ChatActivityResponse.parse((await server.request("GET", `/api/workspaces/${workspaceId}/chat-activity`, { cookie: owner })).body);
      expect((await activity()).knowledgeReview).toEqual([{ projectId, count: 2 }]);
      await setSettings({ reviewCountsAsWaiting: false });
      expect((await activity()).knowledgeReview).toEqual([]);
      await setSettings({ reviewCountsAsWaiting: true });
      expect((await activity()).knowledgeReview).toEqual([{ projectId, count: 2 }]);
    });
  });

  describe("settings", () => {
    it("starts with safe defaults and validates changes", async () => {
      const res = await server.request("GET", `${kb()}/settings`, { cookie: member });
      expect(KnowledgeSettings.parse(res.body)).toEqual({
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
      expect(await setSettings({ proactivity: "hints", trustedSources: ["repo_file", "repo_file"], shareWith: "selected", shareProjectIds: [otherId] })).toMatchObject({
        proactivity: "hints",
        trustedSources: ["repo_file"],
        shareWith: "selected",
        shareProjectIds: [otherId],
        reviewers: "owner_admin",
      });
      expect((await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: {} })).status).toBe(400);
      expect((await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: { shareProjectIds: [crypto.randomUUID()] } })).status).toBe(400);
      expect((await server.request("PUT", `${kb()}/settings`, { cookie: owner, body: { proactivity: "loud" } })).status).toBe(400);
    });
  });

  describe("visibility across projects", () => {
    it("keeps projects closed by default", async () => {
      const mine = await create(owner, { kind: "fact", title: "Secret sauce recipe" });
      const theirs = await create(owner, { kind: "fact", title: "Shop opens at nine" }, otherId);
      expect((await list(owner, "?q=sauce", otherId)).total).toBe(0);
      expect((await list(owner, "?q=shop")).total).toBe(0);
      expect((await server.request("GET", `${kb(otherId)}/${mine.id}`, { cookie: owner })).status).toBe(404);
      expect((await server.request("GET", `${kb()}/${theirs.id}`, { cookie: owner })).status).toBe(404);
      expect((await post(owner, `${kb()}/${mine.id}/edges`, { toId: theirs.id, kind: "similar_to" })).status).toBe(404);
    });

    it("shares with all or selected projects, never project_only entries, and only read-only", async () => {
      const shared = await create(owner, { kind: "fact", title: "Shared recipe" });
      const hidden = await create(owner, { kind: "fact", title: "Hidden recipe", confidentiality: "project_only" });
      const external = await create(owner, { kind: "fact", title: "Internal recipe", confidentiality: "no_external" });

      await setSettings({ shareWith: "all" });
      const seen = await list(owner, "?q=recipe", otherId);
      expect(seen.entries.map((entry) => entry.title).sort()).toEqual(["Internal recipe", "Shared recipe"]);
      expect(seen.entries.every((entry) => entry.scope === "project" && entry.projectId === projectId)).toBe(true);
      expect((await server.request("GET", `${kb(otherId)}/${shared.id}`, { cookie: owner })).status).toBe(200);
      expect((await server.request("GET", `${kb(otherId)}/${hidden.id}`, { cookie: owner })).status).toBe(404);
      expect((await server.request("GET", `${kb(otherId)}/${external.id}`, { cookie: owner })).status).toBe(200);
      // Own scope filter and shared scope filter.
      expect((await list(owner, "?scope=shared&q=recipe", otherId)).total).toBe(2);
      expect((await list(owner, "?scope=own&q=recipe", otherId)).total).toBe(0);
      expect((await list(owner, "?scope=shared&q=recipe")).total).toBe(0);
      // Changing the shared entry from the other project is not possible.
      expect((await server.request("PUT", `${kb(otherId)}/${shared.id}`, { cookie: owner, body: { title: "x" } })).status).toBe(404);

      const third = await createProject(server, owner, workspaceId, "Blog");
      await setSettings({ shareWith: "selected", shareProjectIds: [third] });
      expect((await list(owner, "?q=recipe", otherId)).total).toBe(0);
      expect((await list(owner, "?q=recipe", third)).total).toBe(2);
      await setSettings({ shareWith: "none" });
      expect((await list(owner, "?q=recipe", third)).total).toBe(0);
    });

    it("shows workspace and instance bases to all projects, with the scope filters", async () => {
      const workspaceEntry = await server.request("POST", `/api/workspaces/${workspaceId}/knowledge`, { cookie: owner, body: { kind: "rule", title: "Workspace rule: reply in German" } });
      expect(workspaceEntry.status).toBe(201);
      const instanceEntry = await server.request("POST", "/api/knowledge", { cookie: owner, body: { kind: "rule", title: "Instance rule: no secrets in chat" } });
      expect(instanceEntry.status).toBe(201);
      const hidden = await server.request("POST", "/api/knowledge", { cookie: owner, body: { kind: "rule", title: "Instance only for the project", confidentiality: "project_only" } });
      expect(hidden.status).toBe(201);

      for (const project of [projectId, otherId]) {
        expect((await list(owner, "?scope=workspace", project)).entries.map((entry) => entry.title)).toEqual(["Workspace rule: reply in German"]);
        expect((await list(owner, "?scope=instance", project)).entries.map((entry) => [entry.title, entry.scope])).toEqual([["Instance rule: no secrets in chat", "instance"]]);
        expect((await list(owner, "?q=rule", project)).total).toBe(2);
      }
      const detail = await server.request("GET", `${kb()}/${KnowledgeEntryDetail.parse(workspaceEntry.body).id}`, { cookie: owner });
      expect(KnowledgeEntryDetail.parse(detail.body)).toMatchObject({ scope: "workspace", projectId: null, workspaceId });
      // The project endpoints cannot change them.
      expect((await server.request("PUT", `${kb()}/${KnowledgeEntryDetail.parse(workspaceEntry.body).id}`, { cookie: owner, body: { title: "x" } })).status).toBe(404);
      // Their own endpoints: members read, only managers (workspace) and instance admins (instance) write.
      expect((await server.request("GET", `/api/workspaces/${workspaceId}/knowledge`, { cookie: member })).status).toBe(200);
      expect((await server.request("POST", `/api/workspaces/${workspaceId}/knowledge`, { cookie: member, body: { kind: "rule", title: "x" } })).status).toBe(403);
      expect((await server.request("GET", "/api/knowledge", { cookie: member })).status).toBe(200);
      expect((await server.request("POST", "/api/knowledge", { cookie: member, body: { kind: "rule", title: "x" } })).status).toBe(403);
      expect((await server.request("GET", "/api/knowledge", {})).status).toBe(401);
      expect(KnowledgeListResponse.parse((await server.request("GET", "/api/knowledge", { cookie: member })).body).entries.map((entry) => entry.title)).toContain("Instance only for the project");
    });

    it("promotes an approved entry to the workspace (owner/admin only, never project_only)", async () => {
      const entry = await create(owner, { kind: "rule", title: "Reply in German" });
      const proposed = await create(member, { kind: "rule", title: "Proposed rule" });
      const secret = await create(owner, { kind: "rule", title: "Private rule", confidentiality: "project_only" });
      expect((await post(member, `${kb()}/${entry.id}/promote`, { to: "workspace" })).status).toBe(403);
      expect((await post(owner, `${kb()}/${proposed.id}/promote`, { to: "workspace" })).status).toBe(409);
      expect((await post(owner, `${kb()}/${secret.id}/promote`, { to: "workspace" })).status).toBe(409);
      const promoted = await post(owner, `${kb()}/${entry.id}/promote`, { to: "workspace" });
      expect(promoted.detail).toMatchObject({ scope: "workspace", projectId: null });
      expect(promoted.detail?.history.at(-1)).toMatchObject({ action: "promoted", snapshot: { to: "workspace" } });
      expect((await list(owner, "?scope=workspace", otherId)).entries.map((item) => item.title)).toEqual(["Reply in German"]);
      expect((await list(owner, "?scope=own")).entries.map((item) => item.title).sort()).toEqual(["Private rule", "Proposed rule"]);
      const toInstance = await post(owner, `${kb()}/${(await create(owner, { kind: "rule", title: "For everybody" })).id}/promote`, { to: "instance" });
      expect(toInstance.detail).toMatchObject({ scope: "instance" });
    });
  });

  describe("references become knowledge", () => {
    const sheet = {
      name: "Mira",
      kind: "character",
      description: "Curious apprentice mage.",
      traits: ["red hair"],
      decisions: [{ at: "2026-01-02T10:00:00.000Z", by: "Ada", decision: "Mira wears no hat", reason: "The hat hid her face." }],
    };

    it("syncs a content entry per reference and a decision entry per decision, idempotently", async () => {
      const saved = await server.request("PUT", `/api/workspaces/${workspaceId}/projects/${projectId}/references/mira`, { cookie: owner, body: sheet });
      expect(saved.status).toBe(200);
      await expect.poll(async () => (await list(owner, "?q=mira")).total, { timeout: 3000 }).toBe(2);
      const entries = (await list(owner, "?q=mira")).entries;
      const content = entries.find((entry) => entry.kind === "content");
      const decision = entries.find((entry) => entry.kind === "decision");
      expect(content).toMatchObject({ title: "Mira", status: "approved", sourceCount: 1 });
      expect(decision).toMatchObject({ title: "Mira wears no hat", status: "approved" });
      const detail = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${decision?.id ?? ""}`, { cookie: owner })).body);
      expect(detail.sources).toMatchObject([{ kind: "reference" }]);
      expect(detail.sources[0]?.ref).toMatch(/^mira#[0-9a-f]{12}$/);
      expect(detail.edgesOut).toMatchObject([{ kind: "concerns", entryId: content?.id, title: "Mira" }]);
      expect(detail.body).toContain("Reason: The hat hid her face.");

      // Saving again changes nothing; a second decision and an edited description follow.
      await server.request("PUT", `/api/workspaces/${workspaceId}/projects/${projectId}/references/mira`, { cookie: owner, body: sheet });
      const current = (await list(owner, "?q=mira")).entries;
      expect(current.map((entry) => entry.id).sort()).toEqual(entries.map((entry) => entry.id).sort());
      await server.request("PUT", `/api/workspaces/${workspaceId}/projects/${projectId}/references/mira`, {
        cookie: owner,
        body: { ...sheet, description: "Changed description.", decisions: [...sheet.decisions, { at: "2026-02-01T00:00:00.000Z", by: "Ada", decision: "Blue cloak", reason: "" }] },
      });
      await expect.poll(async () => (await list(owner, "?q=mira")).total, { timeout: 3000 }).toBe(3);
      const contentAfter = KnowledgeEntryDetail.parse((await server.request("GET", `${kb()}/${content?.id ?? ""}`, { cookie: owner })).body);
      expect(contentAfter.body).toContain("Changed description.");
      expect(contentAfter.history.map((entry) => entry.action)).toEqual(["created", "edited"]);
      expect(contentAfter.history[1]?.actor.kind).toBe("system");

      const removed = await server.request("DELETE", `/api/workspaces/${workspaceId}/projects/${projectId}/references/mira`, { cookie: owner, body: {} });
      expect(removed.status).toBe(200);
      await expect.poll(async () => (await list(owner, "?q=mira&status=outdated")).total, { timeout: 3000 }).toBe(3);
    });

    it("backfills references that exist before the first knowledge access", async () => {
      const bytes = JSON.stringify({ version: 1, name: "Old style guide", kind: "style", description: "Pixel art.", context: "", traits: [], decisions: [], palette: [], promptTemplate: "", history: [] });
      const res = await fetch(`${server.baseUrl}/api/workspaces/${workspaceId}/projects/${otherId}/files/content?path=${encodeURIComponent("references/old/reference.json")}`, {
        method: "PUT",
        headers: { cookie: owner, "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" },
        body: bytes,
      });
      expect(res.status).toBe(200);
      await expect.poll(async () => (await list(owner, "?q=style", otherId)).entries.map((entry) => entry.title), { timeout: 3000 }).toEqual(["Old style guide"]);
    });
  });

  describe("project deletion", () => {
    it("deletes the project's knowledge with it", async () => {
      const entry = await create(owner, { kind: "fact", title: "Goes away" });
      await post(owner, `${kb()}/${entry.id}/edges`, { toId: (await create(owner, { kind: "fact", title: "Also" })).id, kind: "similar_to" });
      expect((await server.sql`SELECT count(*)::int AS n FROM knowledge_entries`)[0]).toEqual({ n: 2 });
      const res = await server.request("DELETE", `/api/workspaces/${workspaceId}/projects/${projectId}`, { cookie: owner, body: { confirmName: "Game" } });
      expect(res.status).toBe(200);
      expect((await server.sql`SELECT (SELECT count(*)::int FROM knowledge_entries) AS entries, (SELECT count(*)::int FROM knowledge_edges) AS edges, (SELECT count(*)::int FROM knowledge_history) AS history, (SELECT count(*)::int FROM knowledge_bases WHERE project_id IS NOT NULL) AS bases`)[0]).toEqual({ entries: 0, edges: 0, history: 0, bases: 0 });
    });
  });
});
