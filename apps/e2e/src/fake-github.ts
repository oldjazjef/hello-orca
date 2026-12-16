import { execFileSync, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

// A local stand-in for GitHub: real git repositories behind git's own smart HTTP server (`git http-backend`) over
// HTTPS with a self-signed certificate, and the pull request side of the `gh` CLI (list, create, view, merge, close) on
// top of them. Merging really merges in the repository. Checks of a pull request are set by the test.

export interface GhResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** State of one check as `gh pr view --json statusCheckRollup` reports a check run. */
export interface FakeCheck {
  readonly name: string;
  readonly status: "QUEUED" | "IN_PROGRESS" | "COMPLETED";
  readonly conclusion: "SUCCESS" | "FAILURE" | null;
}

export interface FakePullRequest {
  readonly number: number;
  readonly repo: string;
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  checks: FakeCheck[];
  mergeCommit: string | undefined;
  /** How it was merged (`merge`, `squash`, `rebase`). */
  mergeMethod: string | undefined;
}

export const GITHUB = "https://github.com/";

/** `owner/name` of a `https://github.com/owner/name(.git)` URL. */
export function repoOfUrl(url: string): string {
  return url.slice(GITHUB.length).replace(/\.git$/, "");
}

function git(args: readonly string[], cwd?: string): string {
  return execFileSync("git", [...args], {
    encoding: "utf8",
    ...(cwd === undefined ? {} : { cwd }),
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "E2E",
      GIT_AUTHOR_EMAIL: "e2e@example.com",
      GIT_COMMITTER_NAME: "E2E",
      GIT_COMMITTER_EMAIL: "e2e@example.com",
    },
  }).trim();
}

/** Value of `--name value` in an argument list. */
function option(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

export class FakeGitHub {
  readonly pulls: FakePullRequest[] = [];
  /** Checks that every new pull request starts with (e.g. a pending CI run); `[]` = the repository has no checks. */
  defaultChecks: FakeCheck[] = [];
  /** Every `gh` call, for assertions. */
  readonly ghCalls: string[][] = [];
  readonly root: string;
  readonly caFile: string;
  private readonly keyFile: string;
  private server: Server | undefined;
  private origin = "";

  constructor(root?: string) {
    this.root = root ?? mkdtempSync("/tmp/oe2e-github-");
    this.keyFile = join(this.root, "key.pem");
    this.caFile = join(this.root, "cert.pem");
  }

  /** Starts the HTTPS git server; returns its origin (`https://127.0.0.1:<port>`). */
  async start(): Promise<string> {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "2",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        this.keyFile,
        "-out",
        this.caFile,
      ],
      { stdio: "ignore" },
    );
    const server = createServer(
      { key: readFileSync(this.keyFile), cert: readFileSync(this.caFile) },
      (request, response) => {
        const url = new URL(request.url ?? "/", "https://127.0.0.1");
        // CGI bridge to `git http-backend`; pushing is allowed because REMOTE_USER is set.
        const child = spawn("git", ["http-backend"], {
          env: {
            PATH: process.env["PATH"] ?? "/usr/bin:/bin",
            GIT_PROJECT_ROOT: join(this.root, "repos"),
            GIT_HTTP_EXPORT_ALL: "1",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            REQUEST_METHOD: request.method ?? "GET",
            PATH_INFO: decodeURIComponent(url.pathname),
            QUERY_STRING: url.search.slice(1),
            CONTENT_TYPE: request.headers["content-type"] ?? "",
            HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
            GIT_PROTOCOL:
              typeof request.headers["git-protocol"] === "string"
                ? request.headers["git-protocol"]
                : "",
            REMOTE_USER: "e2e",
            REMOTE_ADDR: "127.0.0.1",
          },
        });
        request.pipe(child.stdin);
        let buffer = Buffer.alloc(0);
        let headersDone = false;
        child.stdout.on("data", (chunk: Buffer) => {
          if (headersDone) {
            response.write(chunk);
            return;
          }
          buffer = Buffer.concat([buffer, chunk]);
          const end = buffer.indexOf("\r\n\r\n");
          if (end === -1) {
            return;
          }
          headersDone = true;
          let status = 200;
          for (const line of buffer
            .subarray(0, end)
            .toString("utf8")
            .split("\r\n")) {
            const colon = line.indexOf(":");
            const name = line.slice(0, colon).trim();
            const value = line.slice(colon + 1).trim();
            if (name.toLowerCase() === "status") {
              status = Number.parseInt(value, 10);
            } else if (name !== "") {
              response.setHeader(name, value);
            }
          }
          response.statusCode = status;
          response.write(buffer.subarray(end + 4));
        });
        child.on("close", () => {
          response.end();
        });
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    this.server = server;
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The git server has no port.");
    }
    this.origin = `https://127.0.0.1:${String((address satisfies AddressInfo).port)}`;
    return this.origin;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server !== undefined) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
    rmSync(this.root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  }

  /** Where git really fetches a `https://github.com/...` URL from (the sidecar's URL is rewritten to it). */
  localUrl(githubUrl: string): string {
    return `${this.origin}/${repoOfUrl(githubUrl)}.git`;
  }

  bareRepo(repo: string): string {
    return join(this.root, "repos", `${repo}.git`);
  }

  /** Creates a repository with an initial commit of `files` on `defaultBranch`; returns its GitHub URL. */
  createRepo(
    repo: string,
    files: Readonly<Record<string, string>>,
    defaultBranch = "main",
  ): string {
    const bare = this.bareRepo(repo);
    mkdirSync(bare, { recursive: true });
    git([
      "init",
      "--bare",
      "--quiet",
      `--initial-branch=${defaultBranch}`,
      bare,
    ]);
    git(["-C", bare, "config", "http.receivepack", "true"]);
    this.commitFiles(repo, defaultBranch, files, "Initial commit");
    return `${GITHUB}${repo}.git`;
  }

  /** Commits `files` on top of `branch` (created from the default branch if missing), as a human would on GitHub. */
  commitFiles(
    repo: string,
    branch: string,
    files: Readonly<Record<string, string>>,
    message: string,
    from?: string,
  ): string {
    const work = mkdtempSync(join(this.root, "work-"));
    try {
      git(["init", "--quiet", work]);
      const bare = this.bareRepo(repo);
      const start = from ?? branch;
      if (git(["-C", bare, "for-each-ref", `refs/heads/${start}`]) !== "") {
        git([
          "-C",
          work,
          "fetch",
          "--quiet",
          bare,
          `refs/heads/${start}:refs/heads/${branch}`,
        ]);
        git(["-C", work, "checkout", "--quiet", branch]);
      } else {
        git(["-C", work, "checkout", "--quiet", "-b", branch]);
      }
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(join(work, path, ".."), { recursive: true });
        writeFileSync(join(work, path), content);
      }
      git(["-C", work, "add", "-A"]);
      git(["-C", work, "commit", "--quiet", "-m", message]);
      git(["-C", work, "push", "--quiet", bare, `HEAD:refs/heads/${branch}`]);
      return git(["-C", work, "rev-parse", "HEAD"]);
    } finally {
      rmSync(work, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
  }

  /** Content of a file on a branch; `undefined` if the file or branch does not exist. */
  fileAt(repo: string, branch: string, path: string): string | undefined {
    try {
      return execFileSync(
        "git",
        ["-C", this.bareRepo(repo), "show", `refs/heads/${branch}:${path}`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
    } catch {
      return undefined;
    }
  }

  branches(repo: string): string[] {
    return git([
      "-C",
      this.bareRepo(repo),
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads",
    ])
      .split("\n")
      .filter((line) => line !== "");
  }

  /** Subjects of the commits on a branch, newest first. */
  log(repo: string, branch: string): string[] {
    return git([
      "-C",
      this.bareRepo(repo),
      "log",
      "--format=%s",
      `refs/heads/${branch}`,
    ]).split("\n");
  }

  setChecks(prNumber: number, checks: FakeCheck[]): void {
    const pull = this.pulls.find((candidate) => candidate.number === prNumber);
    if (pull === undefined) {
      throw new Error(`No pull request #${String(prNumber)}.`);
    }
    pull.checks = checks;
  }

  // --- gh -----------------------------------------------------------------------------------------------------------

  /** Answers a `gh` command as the sidecar would run it (`gh <args>`). */
  gh(argv: readonly string[]): GhResult {
    this.ghCalls.push([...argv]);
    const [command, sub] = argv;
    const repo = option(argv, "--repo");
    if (command === "auth" && sub === "status") {
      return ok(
        "github.com\n  ✓ Logged in to github.com account e2e (keyring)\n",
      );
    }
    if (command !== "pr" || repo === undefined) {
      return fail(`unsupported gh command: ${argv.join(" ")}`);
    }
    switch (sub) {
      case "list":
        return this.list(argv, repo);
      case "create":
        return this.create(argv, repo);
      case "view":
        return this.view(argv, repo);
      case "merge":
        return this.merge(argv, repo);
      case "close":
        return this.close(argv, repo);
      default:
        return fail(`unsupported gh pr command: ${sub ?? ""}`);
    }
  }

  private url(pull: FakePullRequest): string {
    return `${GITHUB}${pull.repo}/pull/${String(pull.number)}`;
  }

  private find(
    repo: string,
    ref: string | undefined,
  ): FakePullRequest | undefined {
    if (ref === undefined) {
      return undefined;
    }
    const number = Number.parseInt(ref, 10);
    return this.pulls.find(
      (pull) =>
        pull.repo === repo &&
        (String(pull.number) === ref ||
          (Number.isNaN(number) && pull.head === ref && pull.state === "OPEN")),
    );
  }

  private list(argv: readonly string[], repo: string): GhResult {
    const head = option(argv, "--head");
    const state = option(argv, "--state") ?? "open";
    const pulls = this.pulls.filter(
      (pull) =>
        pull.repo === repo &&
        (head === undefined || pull.head === head) &&
        (state === "all" || pull.state === state.toUpperCase()),
    );
    const limit = Number.parseInt(option(argv, "--limit") ?? "30", 10);
    return ok(
      JSON.stringify(
        pulls.slice(0, limit).map((pull) => ({
          number: pull.number,
          url: this.url(pull),
          title: pull.title,
          state: pull.state,
          headRefName: pull.head,
          baseRefName: pull.base,
          isDraft: false,
          author: { login: "e2e" },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })),
      ),
    );
  }

  private create(argv: readonly string[], repo: string): GhResult {
    const head = option(argv, "--head");
    const base = option(argv, "--base");
    if (head === undefined || base === undefined) {
      return fail("--head and --base are required");
    }
    if (!this.branches(repo).includes(head)) {
      return fail(
        `pull request create failed: head branch "${head}" does not exist`,
      );
    }
    if (
      this.pulls.some(
        (pull) =>
          pull.repo === repo && pull.head === head && pull.state === "OPEN",
      )
    ) {
      return fail(
        `a pull request for branch "${head}" into branch "${base}" already exists`,
      );
    }
    const pull: FakePullRequest = {
      number: this.pulls.length + 1,
      repo,
      head,
      base,
      title: option(argv, "--title") ?? "",
      body: option(argv, "--body") ?? "",
      state: "OPEN",
      checks: this.defaultChecks.map((check) => ({ ...check })),
      mergeCommit: undefined,
      mergeMethod: undefined,
    };
    this.pulls.push(pull);
    return ok(`${this.url(pull)}\n`);
  }

  private view(argv: readonly string[], repo: string): GhResult {
    const pull = this.find(repo, argv[2]);
    if (pull === undefined) {
      return fail(`no pull requests found for ${argv[2] ?? ""}`);
    }
    const mergeable =
      pull.state !== "OPEN"
        ? "UNKNOWN"
        : this.conflicts(pull)
          ? "CONFLICTING"
          : "MERGEABLE";
    const pending = pull.checks.some((check) => check.status !== "COMPLETED");
    const failing = pull.checks.some((check) => check.conclusion === "FAILURE");
    const mergeStateStatus =
      mergeable === "CONFLICTING"
        ? "DIRTY"
        : failing
          ? "UNSTABLE"
          : pending
            ? "BLOCKED"
            : "CLEAN";
    return ok(
      JSON.stringify({
        url: this.url(pull),
        state: pull.state,
        mergeable,
        mergeStateStatus,
        statusCheckRollup: pull.checks.map((check) => ({
          __typename: "CheckRun",
          name: check.name,
          status: check.status,
          conclusion: check.conclusion ?? "",
        })),
        mergeCommit:
          pull.mergeCommit === undefined ? null : { oid: pull.mergeCommit },
      }),
    );
  }

  /** Would merging the head into the base conflict? (`git merge-tree` without touching the repository.) */
  private conflicts(pull: FakePullRequest): boolean {
    try {
      execFileSync(
        "git",
        [
          "-C",
          this.bareRepo(pull.repo),
          "merge-tree",
          "--write-tree",
          `refs/heads/${pull.base}`,
          `refs/heads/${pull.head}`,
        ],
        { stdio: "ignore" },
      );
      return false;
    } catch {
      return true;
    }
  }

  private merge(argv: readonly string[], repo: string): GhResult {
    const pull = this.find(repo, argv[2]);
    if (pull?.state !== "OPEN") {
      return fail("pull request is not open");
    }
    if (
      pull.checks.some(
        (check) =>
          check.status !== "COMPLETED" || check.conclusion === "FAILURE",
      )
    ) {
      return fail(
        "Pull request is not mergeable: the base branch policy prohibits the merge (required checks).",
      );
    }
    const method = argv.includes("--squash")
      ? "squash"
      : argv.includes("--rebase")
        ? "rebase"
        : "merge";
    const work = mkdtempSync(join(this.root, "merge-"));
    try {
      const bare = this.bareRepo(repo);
      git(["clone", "--quiet", "--branch", pull.base, bare, work]);
      git([
        "-C",
        work,
        "fetch",
        "--quiet",
        "origin",
        `refs/heads/${pull.head}:refs/remotes/origin/${pull.head}`,
      ]);
      if (method === "squash") {
        git([
          "-C",
          work,
          "merge",
          "--squash",
          "--quiet",
          `origin/${pull.head}`,
        ]);
        git([
          "-C",
          work,
          "commit",
          "--quiet",
          "-m",
          `${pull.title} (#${String(pull.number)})`,
        ]);
      } else {
        git([
          "-C",
          work,
          "merge",
          "--no-ff",
          "--quiet",
          "-m",
          `Merge pull request #${String(pull.number)} from ${pull.head}`,
          `origin/${pull.head}`,
        ]);
      }
      git([
        "-C",
        work,
        "push",
        "--quiet",
        "origin",
        `HEAD:refs/heads/${pull.base}`,
      ]);
      pull.mergeCommit = git(["-C", work, "rev-parse", "HEAD"]);
    } catch (error: unknown) {
      return fail(
        `merge failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      rmSync(work, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
    pull.state = "MERGED";
    pull.mergeMethod = method;
    return ok(`✓ Merged pull request #${String(pull.number)}\n`);
  }

  private close(argv: readonly string[], repo: string): GhResult {
    const pull = this.find(repo, argv[2]);
    if (pull?.state !== "OPEN") {
      return fail("pull request is not open");
    }
    pull.state = "CLOSED";
    return ok(`✓ Closed pull request #${String(pull.number)}\n`);
  }
}

function ok(stdout: string): GhResult {
  return { exitCode: 0, stdout, stderr: "" };
}

function fail(stderr: string): GhResult {
  return { exitCode: 1, stdout: "", stderr: `${stderr}\n` };
}
