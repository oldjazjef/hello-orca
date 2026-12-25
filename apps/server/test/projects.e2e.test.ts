import { Project, ProjectDetail, ProjectListResponse, Repository, RepositoryListResponse } from "@orca/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl, registerMember, setupAdmin, startServer, type TestServer } from "./helpers.js";

process.env["ORCA_LOGIN_RATE_LIMIT"] = "1000";

describe.skipIf(databaseUrl === undefined)("Projects and repositories (with Postgres)", () => {
  let server: TestServer;
  let owner: string;
  let workspaceId: string;

  beforeAll(async () => {
    server = await startServer();
  });

  afterAll(async () => {
    await server.close();
  });

  beforeEach(async () => {
    await server.truncate();
    ({ cookie: owner, workspaceId } = await setupAdmin(server));
  });

  const projectsPath = (id = workspaceId) => `/api/workspaces/${id}/projects`;

  async function createProject(cookie = owner, name = "Game"): Promise<Project> {
    const res = await server.request("POST", projectsPath(), { body: { name, description: "My project" }, cookie });
    expect(res.status).toBe(201);
    return Project.parse(res.body);
  }

  it("creates projects (all roles), lists and reads them", async () => {
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const first = await createProject(owner, "First");
    const second = await createProject(mia.cookie, "Second");
    expect(first).toMatchObject({ name: "First", description: "My project", workspaceId, archivedAt: null });

    const list = ProjectListResponse.parse((await server.request("GET", projectsPath(), { cookie: mia.cookie })).body);
    expect(list.projects.map((p) => p.name)).toEqual(["Second", "First"]);

    const detail = ProjectDetail.parse((await server.request("GET", `${projectsPath()}/${second.id}`, { cookie: owner })).body);
    expect(detail).toMatchObject({ id: second.id, repositories: [] });
    const [row] = await server.sql`SELECT created_by FROM projects WHERE id = ${second.id}`;
    expect(row?.["created_by"]).toBe(mia.userId);
  });

  it("renames a project (owners and admins only)", async () => {
    const project = await createProject();
    const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
    const path = `${projectsPath()}/${project.id}`;
    const body = { name: " Lumiona ", description: "Learning game" };
    expect((await server.request("PATCH", path, { body, cookie: mia.cookie })).status).toBe(403);
    expect((await server.request("PATCH", path, { body: { ...body, name: " " }, cookie: owner })).status).toBe(400);
    const res = await server.request("PATCH", path, { body, cookie: owner });
    expect(res.status).toBe(200);
    expect(Project.parse(res.body)).toEqual({ ...project, name: "Lumiona", description: "Learning game" });
    const detail = ProjectDetail.parse((await server.request("GET", path, { cookie: mia.cookie })).body);
    expect(detail.name).toBe("Lumiona");
    const loner = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
    const otherId = Project.pick({ id: true }).parse(loner.body).id;
    expect((await server.request("PATCH", `${projectsPath(otherId)}/${project.id}`, { body, cookie: owner })).status).toBe(404);
  });

  it("validates project bodies", async () => {
    expect((await server.request("POST", projectsPath(), { body: { name: "" }, cookie: owner })).status).toBe(400);
    expect((await server.request("POST", projectsPath(), { body: { name: "X", description: "y".repeat(2001) }, cookie: owner })).status).toBe(400);
    const ok = await server.request("POST", projectsPath(), { body: { name: "Without description" }, cookie: owner });
    expect(Project.parse(ok.body).description).toBe("");
  });

  it("isolates workspaces: non-members get 404, projects are visible only in their own workspace", async () => {
    const project = await createProject();
    const loner = await server.request("POST", "/api/workspaces", { body: { name: "Other" }, cookie: owner });
    const otherId = Project.pick({ id: true }).parse(loner.body).id;
    const guest = await registerMember(server, owner, otherId, "member", "guest@example.com");
    expect((await server.request("GET", projectsPath(), { cookie: guest.cookie })).status).toBe(404);
    expect((await server.request("POST", projectsPath(), { body: { name: "X" }, cookie: guest.cookie })).status).toBe(404);
    expect((await server.request("GET", `${projectsPath()}/${project.id}`, { cookie: guest.cookie })).status).toBe(404);
    // The project is not reachable via the foreign workspace either.
    expect((await server.request("GET", `${projectsPath(otherId)}/${project.id}`, { cookie: owner })).status).toBe(404);
    expect((await server.request("GET", `${projectsPath()}/not-a-uuid`, { cookie: owner })).status).toBe(404);
    expect((await server.request("GET", projectsPath())).status).toBe(401);
  });

  describe("Repositories", () => {
    let project: Project;
    const repos = () => `${projectsPath()}/${project.id}/repositories`;

    beforeEach(async () => {
      project = await createProject();
    });

    it("adds, lists and removes repositories", async () => {
      const add = await server.request("POST", repos(), {
        body: { url: "https://github.com/acme/game.git", alias: "game-client" },
        cookie: owner,
      });
      expect(add.status).toBe(201);
      const repo = Repository.parse(add.body);
      expect(repo).toMatchObject({ alias: "game-client", defaultBranch: "main", url: "https://github.com/acme/game.git", projectId: project.id });
      const ssh = await server.request("POST", repos(), {
        body: { url: "git@github.com:acme/assets.git", alias: "assets", defaultBranch: "release/1.0" },
        cookie: owner,
      });
      expect(ssh.status).toBe(201);

      const list = RepositoryListResponse.parse((await server.request("GET", repos(), { cookie: owner })).body);
      expect(list.repositories.map((r) => r.alias)).toEqual(["assets", "game-client"]);
      const detail = ProjectDetail.parse((await server.request("GET", `${projectsPath()}/${project.id}`, { cookie: owner })).body);
      expect(detail.repositories).toHaveLength(2);

      expect((await server.request("DELETE", `${repos()}/${repo.id}`, { body: {}, cookie: owner })).status).toBe(200);
      expect((await server.request("DELETE", `${repos()}/${repo.id}`, { body: {}, cookie: owner })).status).toBe(404);
      expect(RepositoryListResponse.parse((await server.request("GET", repos(), { cookie: owner })).body).repositories).toHaveLength(1);
    });

    it("does not let members add or remove repositories (the host clones with its owner's credentials)", async () => {
      const mia = await registerMember(server, owner, workspaceId, "member", "mia@example.com");
      const body = { url: "ssh://git@host.example/team/repo.git", alias: "r1" };
      expect((await server.request("POST", repos(), { body, cookie: mia.cookie })).status).toBe(403);
      expect(await server.sql`SELECT 1 FROM project_repositories`).toHaveLength(0);
      // Reading stays allowed; a member cannot remove a repository created by the owner.
      const added = Repository.parse((await server.request("POST", repos(), { body, cookie: owner })).body);
      expect((await server.request("GET", repos(), { cookie: mia.cookie })).status).toBe(200);
      expect((await server.request("DELETE", `${repos()}/${added.id}`, { body: {}, cookie: mia.cookie })).status).toBe(403);
      expect(await server.sql`SELECT 1 FROM project_repositories`).toHaveLength(1);
    });

    it("lets admins manage repositories", async () => {
      const ada = await registerMember(server, owner, workspaceId, "admin", "ada@example.com");
      const res = await server.request("POST", repos(), { body: { url: "ssh://git@host.example/team/repo.git", alias: "r1" }, cookie: ada.cookie });
      expect(res.status).toBe(201);
      expect((await server.request("DELETE", `${repos()}/${Repository.parse(res.body).id}`, { body: {}, cookie: ada.cookie })).status).toBe(200);
    });

    it("makes the alias unique per project (409), in another project it is free", async () => {
      const body = { url: "https://github.com/acme/a.git", alias: "same" };
      expect((await server.request("POST", repos(), { body, cookie: owner })).status).toBe(201);
      expect((await server.request("POST", repos(), { body: { ...body, url: "https://github.com/acme/b.git" }, cookie: owner })).status).toBe(409);
      const other = await createProject(owner, "Other");
      expect((await server.request("POST", `${projectsPath()}/${other.id}/repositories`, { body, cookie: owner })).status).toBe(201);
    });

    it("rejects invalid aliases", async () => {
      const url = "https://github.com/acme/a.git";
      for (const alias of ["", "Game", "-a", "a b", "../etc", "a/b", "ä", "x".repeat(64), "a_b"]) {
        const res = await server.request("POST", repos(), { body: { url, alias }, cookie: owner });
        expect(res.status, alias).toBe(400);
      }
      expect((await server.request("POST", repos(), { body: { url, alias: "x".repeat(63) }, cookie: owner })).status).toBe(201);
    });

    it("rejects invalid URLs and URLs with credentials", async () => {
      for (const url of [
        "",
        "ftp://github.com/a/b.git",
        "http://github.com/a/b.git",
        "github.com/a/b.git",
        "file:///etc/passwd",
        "https://user:secret@github.com/a/b.git",
        "https://token@github.com/a/b.git",
        "ssh://git:pw@github.com/a/b.git",
        "https://github.com",
        "https://github.com/a/b.git?token=1",
        "git@github.com",
        "https://github.com/a b.git",
        "-oProxyCommand=x@host:path",
      ]) {
        const res = await server.request("POST", repos(), { body: { url, alias: "ok" }, cookie: owner });
        expect(res.status, url).toBe(400);
      }
      expect(await server.sql`SELECT 1 FROM project_repositories`).toHaveLength(0);
    });

    it("rejects invalid branch names", async () => {
      for (const defaultBranch of ["", "-x", "a..b", "a b", "x.lock", "a//b"]) {
        const res = await server.request("POST", repos(), { body: { url: "https://github.com/a/b.git", alias: "ok", defaultBranch }, cookie: owner });
        expect(res.status, defaultBranch).toBe(400);
      }
    });

    it("does not know repositories of foreign projects (404) and the database enforces the alias format", async () => {
      const added = Repository.parse(
        (await server.request("POST", repos(), { body: { url: "https://github.com/a/b.git", alias: "ok" }, cookie: owner })).body,
      );
      const other = await createProject(owner, "Other");
      expect((await server.request("DELETE", `${projectsPath()}/${other.id}/repositories/${added.id}`, { body: {}, cookie: owner })).status).toBe(404);
      await expect(
        server.sql`INSERT INTO project_repositories (project_id, url, alias) VALUES (${project.id}, 'https://x.example/a.git', 'Bad Alias')`,
      ).rejects.toThrow();
    });
  });
});
