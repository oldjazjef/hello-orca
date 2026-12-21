import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, parseCli } from "../src/cli.js";
import type { CommandContext } from "../src/commands.js";
import { ConfigStore } from "../src/config.js";
import { CliError } from "../src/errors.js";
import { FakeDocker } from "./fakes.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const HOST_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";

function context(docker = new FakeDocker(), fetchFn?: CommandContext["fetch"]): { context: CommandContext; lines: string[]; store: ConfigStore } {
  const dir = mkdtempSync(join(tmpdir(), "orca-host-cli-"));
  dirs.push(dir);
  const lines: string[] = [];
  const store = new ConfigStore(join(dir, "cfg"));
  return { context: { store, docker, io: { out: (line) => lines.push(line) }, ...(fetchFn === undefined ? {} : { fetch: fetchFn }) }, lines, store };
}

describe("parseCli", () => {
  it("parses join with link, name, several capabilities and image", () => {
    expect(parseCli(["join", "https://x/hosts/join/t", "--name", "PC", "--capability", "gpu", "--capability", "unity=6", "--image", "my-runner", "--security-opt", "seccomp=unconfined"])).toEqual({
      command: "join",
      link: "https://x/hosts/join/t",
      name: "PC",
      image: "my-runner",
      capabilities: ["gpu", "unity=6"],
      securityOpts: ["seccomp=unconfined"],
    });
  });

  it("parses run, status, --help and --version", () => {
    expect(parseCli(["run", "--server", "https://x"])).toMatchObject({ command: "run", server: "https://x" });
    expect(parseCli(["status"]).command).toBe("status");
    expect(parseCli([]).command).toBe("help");
    expect(parseCli(["--help"]).command).toBe("help");
    expect(parseCli(["-v"]).command).toBe("version");
  });

  it("rejects wrong invocations with a hint", () => {
    expect(() => parseCli(["join"])).toThrow(CliError);
    expect(() => parseCli(["join", "a", "b"])).toThrow(CliError);
    expect(() => parseCli(["dance"])).toThrow(/Unknown command/);
    expect(() => parseCli(["run", "--unknown"])).toThrow(CliError);
  });
});

describe("join", () => {
  const link = "http://localhost:3000/hosts/join/secret-token";

  it("checks Docker first and reports missing Docker in English, without consuming the token", async () => {
    const docker = new FakeDocker();
    docker.checkResult = { ok: false, problem: "not_installed", detail: "" };
    let fetched = false;
    const { context: ctx } = context(docker, () => {
      fetched = true;
      return Promise.reject(new Error("must not be called"));
    });
    await expect(main(["join", link], ctx, new AbortController().signal, "0.0.0")).rejects.toThrow(/Docker was not found/);
    expect(fetched).toBe(false);
  });

  it("reports a dead daemon and missing permissions understandably", async () => {
    const docker = new FakeDocker();
    docker.checkResult = { ok: false, problem: "daemon_unreachable", detail: "Cannot connect" };
    await expect(main(["join", link], context(docker).context, new AbortController().signal, "0.0.0")).rejects.toThrow(/Docker daemon is not responding/);
    docker.checkResult = { ok: false, problem: "permission_denied", detail: "" };
    await expect(main(["join", link], context(docker).context, new AbortController().signal, "0.0.0")).rejects.toThrow(/Access to Docker was denied/);
  });

  it("joins, sends token and name and saves the configuration with capabilities", async () => {
    let body: unknown;
    let url = "";
    const { context: ctx, lines, store } = context(new FakeDocker(), (input, init) => {
      url = input;
      body = JSON.parse(typeof init.body === "string" ? init.body : "null");
      return Promise.resolve(Response.json({ hostId: HOST_ID, hostToken: "host-token", workspaceId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d" }, { status: 201 }));
    });
    await main(["join", link, "--name", "My PC", "--capability", "gpu"], ctx, new AbortController().signal, "0.0.0");
    expect(url).toBe("http://localhost:3000/api/hosts/enroll");
    expect(body).toEqual({ registrationToken: "secret-token", name: "My PC" });
    expect(store.select(undefined)).toMatchObject({ serverUrl: "http://localhost:3000", hostId: HOST_ID, hostToken: "host-token", capabilities: [{ name: "gpu" }] });
    expect(lines.join("\n")).toContain("joined");
  });

  it("prints the server's message on a rejected token and saves nothing", async () => {
    const { context: ctx, store } = context(new FakeDocker(), () => Promise.resolve(Response.json({ message: "This registration token has already been used." }, { status: 410 })));
    await expect(main(["join", link], ctx, new AbortController().signal, "0.0.0")).rejects.toThrow(/already been used/);
    expect(store.instances()).toEqual([]);
  });

  it("rejects invalid capabilities before the token is consumed", async () => {
    const { context: ctx } = context();
    await expect(main(["join", link, "--capability", "Wrong!"], ctx, new AbortController().signal, "0.0.0")).rejects.toThrow(/Invalid capability/);
  });
});

describe("status", () => {
  it("shows Docker and joined instances", async () => {
    const { context: ctx, lines, store } = context();
    await main(["status"], ctx, new AbortController().signal, "0.0.0");
    expect(lines.join("\n")).toContain("Not joined to any instance yet");
    store.save({ serverUrl: "https://orca.example.com", hostId: HOST_ID, hostToken: "t", name: "PC", capabilities: [], runnerImage: "orca-runner", runnerSecurityOpts: [], connectorRoots: [] });
    lines.length = 0;
    await main(["status"], ctx, new AbortController().signal, "0.0.0");
    const output = lines.join("\n");
    expect(output).toContain("Docker: ready");
    expect(output).toContain("https://orca.example.com");
    expect(output).toContain("Daemon: not running");
  });
});
