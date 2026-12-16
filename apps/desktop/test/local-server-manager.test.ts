import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalServerManager } from "../src/local-server/manager.js";
import { getEnvValue } from "../src/local-server/env-file.js";
import type { CommandRunner, RunOptions, RunResult } from "../src/local-server/runner.js";
import type { LocalServerConfig } from "../src/local-server/config.js";

const repo = join(__dirname, "..", "..", "..");

interface Call {
  command: string;
  args: string[];
  options: RunOptions;
}

type Handler = (args: string[]) => Partial<RunResult> | undefined;

class StubRunner implements CommandRunner {
  readonly calls: Call[] = [];
  constructor(private handler: Handler = () => undefined) {}
  setHandler(handler: Handler): void {
    this.handler = handler;
  }
  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    this.calls.push({ command, args: [...args], options });
    const override = this.handler([...args]);
    return Promise.resolve({ exitCode: 0, stdout: "", stderr: "", ...override });
  }
  /** The docker arguments as text, without the preliminary Docker check. */
  commands(): string[] {
    return this.calls.map((call) => call.args.join(" "));
  }
}

const config: LocalServerConfig = { host: "localhost", tlsMode: "off", version: "1.2.3", httpPort: 8080, httpsPort: 443 };
const PREFLIGHT = ["--version", "compose version", "info"];
const COMPOSE = "compose --env-file .env";

let dir: string;
let bundleDir: string;
let serverDir: string;
let runner: StubRunner;
let manager: LocalServerManager;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orca-desktop-test-"));
  bundleDir = join(dir, "bundle");
  serverDir = join(dir, "userData", "server");
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(join(bundleDir, "docker-compose.yml"), readFileSync(join(repo, "deploy", "server", "docker-compose.yml")));
  writeFileSync(join(bundleDir, ".env.example"), readFileSync(join(repo, "deploy", "server", ".env.example")));
  writeFileSync(join(bundleDir, "Caddyfile"), readFileSync(join(repo, "docker", "Caddyfile")));
  runner = new StubRunner();
  lines = [];
  // First call: database password, second: setup code (at least 16 characters).
  const randoms = ["deadbeef", "0123456789abcdef0123456789abcdef"];
  manager = new LocalServerManager({
    runner,
    bundleDir,
    serverDir,
    appVersion: "1.2.3",
    randomPassword: () => randoms.shift() ?? "fedcba9876543210fedcba9876543210",
    onOutput: (line) => lines.push(line),
  });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("checkDocker", () => {
  it("checks docker, compose and the daemon in order", async () => {
    runner.setHandler((args) => (args[0] === "--version" ? { stdout: "Docker version 27.0.0\n" } : undefined));
    expect(await manager.checkDocker()).toEqual({ ok: true, version: "Docker version 27.0.0" });
    expect(runner.commands()).toEqual(PREFLIGHT);
  });

  it("reports missing Docker", async () => {
    runner.setHandler(() => ({ exitCode: null, failure: "not-found" }));
    const result = await manager.checkDocker();
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toContain("Docker was not found");
    expect(runner.calls).toHaveLength(1);
  });

  it("reports missing Compose v2", async () => {
    runner.setHandler((args) => (args[1] === "version" ? { exitCode: 1 } : undefined));
    const result = await manager.checkDocker();
    expect(!result.ok && result.error).toContain("Compose v2");
  });

  it("reports a daemon that is not running", async () => {
    runner.setHandler((args) => (args[0] === "info" ? { exitCode: 1, stderr: "Cannot connect to the Docker daemon" } : undefined));
    const result = await manager.checkDocker();
    expect(!result.ok && result.error).toContain("Docker daemon is not responding");
  });

  it("includes the error output of docker info and the Rancher hint", async () => {
    runner.setHandler((args) =>
      args[0] === "info" ? { exitCode: 1, stderr: "permission denied while trying to connect to the docker API" } : undefined,
    );
    const result = await manager.checkDocker();
    const error = result.ok ? "" : result.error;
    expect(error).toContain("permission denied while trying");
    expect(error).toContain("dockerd (moby)");
    expect(error).toContain("containerd");
  });
});

describe("install", () => {
  it("copies the files and writes .env with a random password", async () => {
    const result = await manager.install(config);
    expect(result.ok).toBe(true);
    for (const name of ["docker-compose.yml", ".env.example", "Caddyfile"]) {
      expect(existsSync(join(serverDir, name))).toBe(true);
    }
    const env = readFileSync(join(serverDir, ".env"), "utf8");
    expect(getEnvValue(env, "POSTGRES_PASSWORD")).toBe("deadbeef");
    expect(getEnvValue(env, "DATABASE_URL")).toBe("postgres://orca:deadbeef@postgres:5432/orca");
    expect(getEnvValue(env, "ORCA_HTTP_PORT")).toBe("8080");
    expect(getEnvValue(env, "ORCA_VERSION")).toBe("1.2.3");
    expect(getEnvValue(env, "ORCA_SETUP_TOKEN")).toBe("0123456789abcdef0123456789abcdef");
    expect(manager.setupToken()).toBe("0123456789abcdef0123456789abcdef");
    if (process.platform !== "win32") {
      expect(statSync(join(serverDir, ".env")).mode & 0o077).toBe(0);
    }
    expect(runner.commands()).toEqual(PREFLIGHT);
    expect(manager.readConfig()).toEqual(config);
  });

  it("keeps the password of an existing .env and only changes the settings", async () => {
    await manager.install(config);
    const result = await manager.install({ ...config, host: "orca.example.ch", tlsMode: "auto" });
    expect(result.ok).toBe(true);
    const env = readFileSync(join(serverDir, ".env"), "utf8");
    expect(getEnvValue(env, "POSTGRES_PASSWORD")).toBe("deadbeef");
    expect(getEnvValue(env, "ORCA_SETUP_TOKEN")).toBe("0123456789abcdef0123456789abcdef");
    expect(getEnvValue(env, "ORCA_PUBLIC_URL")).toBe("orca.example.ch");
    expect(getEnvValue(env, "ORCA_TLS_MODE")).toBe("auto");
  });

  it("aborts without Docker and creates nothing", async () => {
    runner.setHandler(() => ({ exitCode: null, failure: "not-found" }));
    expect((await manager.install(config)).ok).toBe(false);
    expect(existsSync(serverDir)).toBe(false);
  });

  it("reports missing bundle files", async () => {
    rmSync(join(bundleDir, "Caddyfile"));
    const result = await manager.install(config);
    expect(!result.ok && result.error).toContain("Caddyfile");
  });
});

describe("start", () => {
  it("refuses to start without setup", async () => {
    const result = await manager.start();
    expect(result.ok).toBe(false);
  });

  it("starts with up -d when all images are present", async () => {
    await manager.install(config);
    runner.calls.length = 0;
    runner.setHandler((args) => (args.includes("--images") ? { stdout: "ghcr.io/oldjazjef/orca-server:1.2.3\npostgres:17\ncaddy:2\n" } : undefined));
    const result = await manager.start();
    expect(result.ok).toBe(true);
    expect(runner.commands()).toEqual([
      ...PREFLIGHT,
      `${COMPOSE} config --images`,
      "image inspect --format {{.Id}} ghcr.io/oldjazjef/orca-server:1.2.3",
      "image inspect --format {{.Id}} postgres:17",
      "image inspect --format {{.Id}} caddy:2",
      `${COMPOSE} up -d`,
    ]);
    for (const call of runner.calls) {
      expect(call.command).toBe("docker");
      expect(call.options.cwd).toBe(serverDir);
    }
  });

  it("pulls missing images (postgres) before starting", async () => {
    await manager.install(config);
    runner.calls.length = 0;
    runner.setHandler((args) => {
      if (args.includes("--images")) {
        return { stdout: "ghcr.io/oldjazjef/orca-server:1.2.3\npostgres:17\ncaddy:2\n" };
      }
      if (args[0] === "image" && args.includes("postgres:17")) {
        return { exitCode: 1 };
      }
      return undefined;
    });
    expect((await manager.start()).ok).toBe(true);
    const commands = runner.commands();
    expect(commands.slice(-2)).toEqual(["pull postgres:17", `${COMPOSE} up -d`]);
    expect(lines.join("\n")).toContain("postgres:17");
  });

  it("pulls a missing server image from GHCR without a sign-in", async () => {
    await manager.install(config);
    runner.calls.length = 0;
    runner.setHandler((args) => {
      if (args.includes("--images")) {
        return { stdout: "ghcr.io/oldjazjef/orca-server:1.2.3\npostgres:17\n" };
      }
      return args[0] === "image" && args.includes("ghcr.io/oldjazjef/orca-server:1.2.3") ? { exitCode: 1 } : undefined;
    });
    expect((await manager.start()).ok).toBe(true);
    expect(runner.commands().slice(-2)).toEqual(["pull ghcr.io/oldjazjef/orca-server:1.2.3", `${COMPOSE} up -d`]);
    expect(runner.commands().some((c) => c.includes("login"))).toBe(false);
  });

  it("points to the image file when the server image cannot be pulled, without starting", async () => {
    await manager.install(config);
    runner.calls.length = 0;
    runner.setHandler((args) => {
      if (args.includes("--images")) {
        return { stdout: "ghcr.io/oldjazjef/orca-server:1.2.3\npostgres:17\n" };
      }
      if (args[0] === "pull") {
        return { exitCode: 1, stderr: "dial tcp: lookup ghcr.io: no such host" };
      }
      return args[0] === "image" && args.includes("ghcr.io/oldjazjef/orca-server:1.2.3") ? { exitCode: 1 } : undefined;
    });
    const result = await manager.start();
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("ghcr.io/oldjazjef/orca-server:1.2.3");
    expect(!result.ok && result.error).toContain("Load image");
    expect(runner.commands().some((c) => c.endsWith("up -d"))).toBe(false);
  });
});

describe("stop, status, logs", () => {
  beforeEach(async () => {
    await manager.install(config);
    runner.calls.length = 0;
  });

  it("stops with compose stop", async () => {
    expect((await manager.stop()).ok).toBe(true);
    expect(runner.commands()).toEqual([...PREFLIGHT, `${COMPOSE} stop`]);
  });

  it("reads the status from compose ps --format json", async () => {
    const entry = (service: string, health: string): string => JSON.stringify({ Service: service, State: "running", Health: health });
    runner.setHandler(() => ({ stdout: [entry("server", "healthy"), entry("postgres", "healthy"), entry("caddy", "")].join("\n") }));
    const result = await manager.status();
    expect(result).toMatchObject({ ok: true, status: { installed: true, phase: "running", url: "http://localhost:8080", setupToken: "0123456789abcdef0123456789abcdef" } });
    expect(runner.commands()).toEqual([`${COMPOSE} ps --all --format json`]);
  });

  it("reports errors of the status query", async () => {
    runner.setHandler(() => ({ exitCode: 1, stderr: "error during connect: open //./pipe/docker_engine" }));
    const result = await manager.status();
    expect(!result.ok && result.error).toContain("Docker daemon");
  });

  it("returns the not-installed state without calling docker when not set up", async () => {
    const fresh = new LocalServerManager({ runner, bundleDir, serverDir: join(dir, "leer"), appVersion: "1.2.3" });
    runner.calls.length = 0;
    expect(await fresh.status()).toMatchObject({ ok: true, status: { installed: false, phase: "stopped", url: null, setupToken: null } });
    expect(runner.calls).toHaveLength(0);
  });

  it("reads the last log lines and limits the count", async () => {
    runner.setHandler(() => ({ stdout: "zeile 1\nzeile 2\n" }));
    expect(await manager.logs(50)).toEqual({ ok: true, text: "zeile 1\nzeile 2" });
    await manager.logs(99999);
    expect(runner.commands()).toEqual([`${COMPOSE} logs --no-color --tail 50`, `${COMPOSE} logs --no-color --tail 2000`]);
  });
});

describe("update", () => {
  let imageFile: string;
  const loaded = (version: string) => (args: string[]) =>
    args[0] === "load"
      ? { stdout: `Loaded image: ghcr.io/oldjazjef/orca-server:${version}\n` }
      : args.includes("--images")
        ? { stdout: `ghcr.io/oldjazjef/orca-server:${version}\n` }
        : undefined;

  beforeEach(async () => {
    await manager.install(config);
    imageFile = join(dir, "orca-server-image-2.0.0.tar.gz");
    writeFileSync(imageFile, "attrappe");
    runner.calls.length = 0;
  });

  it("loads the file, sets the version from the image and restarts without pulling", async () => {
    runner.setHandler(loaded("2.0.0"));
    const result = await manager.update(imageFile);
    expect(result).toEqual({ ok: true, message: "Updated to 2.0.0." });
    expect(getEnvValue(readFileSync(join(serverDir, ".env"), "utf8"), "ORCA_VERSION")).toBe("2.0.0");
    const commands = runner.commands();
    expect(commands).toContain(`load -i ${imageFile}`);
    expect(commands.at(-1)).toBe(`${COMPOSE} up -d`);
    expect(commands.some((c) => c.startsWith("pull") || c.includes(" pull"))).toBe(false);
  });

  it("restores the old version when the start fails", async () => {
    runner.setHandler((args) => (args.includes("up") ? { exitCode: 1, stderr: "port is already allocated" } : loaded("2.0.0")(args)));
    expect((await manager.update(imageFile)).ok).toBe(false);
    expect(getEnvValue(readFileSync(join(serverDir, ".env"), "utf8"), "ORCA_VERSION")).toBe("1.2.3");
  });

  it("reports a file without a server image (e.g. the host images)", async () => {
    runner.setHandler((args) => (args[0] === "load" ? { stdout: "Loaded image: ghcr.io/oldjazjef/orca-host:2.0.0\n" } : undefined));
    const result = await manager.update(imageFile);
    expect(!result.ok && result.error).toContain("does not contain an orca-server image");
    expect(getEnvValue(readFileSync(join(serverDir, ".env"), "utf8"), "ORCA_VERSION")).toBe("1.2.3");
  });

  it("rejects missing files and wrong extensions without calling docker load", async () => {
    expect((await manager.update(join(dir, "does-not-exist.tar.gz"))).ok).toBe(false);
    expect((await manager.update(join(dir, "image.zip"))).ok).toBe(false);
    expect(runner.commands().some((c) => c.startsWith("load"))).toBe(false);
  });
});

describe("saveConfig", () => {
  beforeEach(async () => {
    await manager.install(config);
    runner.calls.length = 0;
  });

  it("saves without calling docker", async () => {
    const result = await manager.saveConfig({ ...config, httpPort: 9090 }, false);
    expect(result.ok).toBe(true);
    expect(manager.readConfig()?.httpPort).toBe(9090);
    expect(runner.calls).toHaveLength(0);
  });

  it("applies the settings to a running stack with up -d", async () => {
    runner.setHandler((args) => {
      if (args.includes("ps")) {
        return {
          stdout: ["server", "postgres", "caddy"].map((s) => JSON.stringify({ Service: s, State: "running", Health: "" })).join("\n"),
        };
      }
      return args.includes("--images") ? { stdout: "x:1\n" } : undefined;
    });
    expect((await manager.saveConfig({ ...config, httpPort: 9090 }, true)).ok).toBe(true);
    expect(runner.commands().at(-1)).toBe(`${COMPOSE} up -d`);
  });

  it("does not start a stopped stack", async () => {
    await manager.saveConfig({ ...config, httpPort: 9090 }, true);
    expect(runner.commands().some((c) => c.endsWith("up -d"))).toBe(false);
  });
});

describe("uninstall", () => {
  beforeEach(async () => {
    await manager.install(config);
    runner.calls.length = 0;
  });

  it("removes containers and keeps the volumes", async () => {
    expect((await manager.uninstall(false)).ok).toBe(true);
    expect(runner.commands()).toEqual([...PREFLIGHT, `${COMPOSE} down`]);
  });

  it("also deletes the volumes with purge", async () => {
    expect((await manager.uninstall(true)).ok).toBe(true);
    expect(runner.commands().at(-1)).toBe(`${COMPOSE} down --volumes`);
  });
});

describe("loadImage", () => {
  let imageFile: string;
  beforeEach(() => {
    imageFile = join(dir, "orca-server-image-1.2.3.tar.gz");
    writeFileSync(imageFile, "attrappe");
  });

  it("loads with docker load -i and reports the version, without registry access", async () => {
    runner.setHandler((args) => (args[0] === "load" ? { stdout: "Loaded image: ghcr.io/oldjazjef/orca-server:1.2.3\n" } : undefined));
    const result = await manager.loadImage(imageFile);
    expect(result).toMatchObject({ ok: true, version: "1.2.3" });
    expect(runner.commands()).toEqual([...PREFLIGHT, `load -i ${imageFile}`]);
    expect(runner.commands().some((c) => /login|pull/.test(c))).toBe(false);
    expect(runner.calls.at(-1)?.options.cwd).toBe(serverDir);
  });

  it("points out that an update is needed when a version is configured", async () => {
    await manager.install(config);
    runner.setHandler((args) => (args[0] === "load" ? { stdout: "Loaded image: ghcr.io/oldjazjef/orca-server:2.0.0\n" } : undefined));
    const result = await manager.loadImage(imageFile);
    expect(result.ok && result.message).toContain("version 1.2.3");
    expect(manager.readConfig()?.version).toBe("1.2.3");
  });

  it("rejects empty paths, wrong extensions and missing files", async () => {
    expect((await manager.loadImage("")).ok).toBe(false);
    expect((await manager.loadImage(join(dir, "x.zip"))).ok).toBe(false);
    expect((await manager.loadImage(join(dir, "missing.tar.gz"))).ok).toBe(false);
    expect(runner.commands().some((c) => c.startsWith("load"))).toBe(false);
  });

  it("reports an error from docker load", async () => {
    runner.setHandler((args) => (args[0] === "load" ? { exitCode: 1, stderr: "unexpected EOF" } : undefined));
    const result = await manager.loadImage(imageFile);
    expect(!result.ok && result.error).toContain("unexpected EOF");
  });
});

describe("lock", () => {
  it("allows only one modifying operation at a time", async () => {
    await manager.install(config);
    const first = manager.stop();
    const second = await manager.stop();
    expect(second.ok).toBe(false);
    expect((await first).ok).toBe(true);
  });
});
