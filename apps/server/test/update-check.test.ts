import { compareReleaseVersions, parseReleaseVersion, ServerUpdateStatus } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { parseConfig, type AppConfig } from "../src/config/env.js";
import { latestReleaseFrom, UpdateCheckService, updateStateFor, type UpdateFetch } from "../src/admin/update-check.service.js";

const DATABASE_URL = "postgres://u:p@localhost:5432/db";

function release(tag: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: tag,
    html_url: `https://github.com/oldjazjef/hello-orca/releases/tag/${tag}`,
    published_at: "2026-12-16T10:00:00Z",
    draft: false,
    prerelease: false,
    ...extra,
  };
}

function config(version: string, check = "on"): AppConfig {
  return parseConfig({ DATABASE_URL, ORCA_VERSION: version, ORCA_UPDATE_CHECK: check });
}

function service(cfg: AppConfig, responses: (() => Response)[]): { service: UpdateCheckService; calls: string[] } {
  const calls: string[] = [];
  const fetchFn: UpdateFetch = (url) => {
    calls.push(url);
    const next = responses.shift();
    return next === undefined ? Promise.reject(new Error("no response")) : Promise.resolve(next());
  };
  return { service: new UpdateCheckService(cfg, fetchFn), calls };
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("release versions", () => {
  it("reads X.Y.Z with or without v and rejects everything else", () => {
    expect(parseReleaseVersion("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseReleaseVersion("0.0.10")).toEqual({ major: 0, minor: 0, patch: 10 });
    for (const value of ["dev", "1.2", "1.2.3-test", "v1.2.3.4", ""]) {
      expect(parseReleaseVersion(value)).toBeNull();
    }
  });

  it("compares numerically, not as text", () => {
    const v = (value: string) => parseReleaseVersion(value) ?? { major: -1, minor: 0, patch: 0 };
    expect(compareReleaseVersions(v("0.0.10"), v("0.0.9"))).toBeGreaterThan(0);
    expect(compareReleaseVersions(v("1.0.0"), v("0.99.99"))).toBeGreaterThan(0);
    expect(compareReleaseVersions(v("1.2.3"), v("v1.2.3"))).toBe(0);
  });
});

describe("update state", () => {
  const latest = { version: "0.1.0", url: "https://example.com", publishedAt: null };
  it("is available only for a newer release", () => {
    expect(updateStateFor("0.0.9", latest)).toBe("available");
    expect(updateStateFor("0.1.0", latest)).toBe("current");
    expect(updateStateFor("0.2.0", latest)).toBe("current");
    expect(updateStateFor("dev", latest)).toBe("development");
  });

  it("ignores drafts, pre-releases and odd tags", () => {
    expect(latestReleaseFrom(release("v1.0.0"))?.version).toBe("1.0.0");
    expect(latestReleaseFrom(release("v1.0.0", { prerelease: true }))).toBeNull();
    expect(latestReleaseFrom(release("v1.0.0", { draft: true }))).toBeNull();
    expect(latestReleaseFrom(release("nightly"))).toBeNull();
    expect(latestReleaseFrom({ unexpected: true })).toBeNull();
  });
});

describe("UpdateCheckService", () => {
  it("is off in tests unless switched on, and off with ORCA_UPDATE_CHECK=off", async () => {
    expect(parseConfig({ DATABASE_URL, NODE_ENV: "test" }).updateCheck.enabled).toBe(false);
    expect(parseConfig({ DATABASE_URL, NODE_ENV: "production" }).updateCheck.enabled).toBe(true);
    const { service: off, calls } = service(config("0.0.9", "off"), [json(release("v0.1.0"))]);
    await off.check();
    expect(calls).toEqual([]);
    expect(off.status().state).toBe("disabled");
    expect(off.status().latestVersion).toBeNull();
  });

  it("reports a newer release with its link and the update guide", async () => {
    const { service: s, calls } = service(config("0.0.9"), [json(release("v0.1.0"))]);
    expect(s.status().state).toBe("pending");
    await s.check();
    expect(calls).toEqual(["https://api.github.com/repos/oldjazjef/hello-orca/releases/latest"]);
    const status = ServerUpdateStatus.parse(s.status());
    expect(status).toMatchObject({
      state: "available",
      currentVersion: "0.0.9",
      latestVersion: "0.1.0",
      releaseUrl: "https://github.com/oldjazjef/hello-orca/releases/tag/v0.1.0",
      publishedAt: "2026-12-16T10:00:00.000Z",
      error: null,
      guideUrl: "https://github.com/oldjazjef/hello-orca/blob/main/deploy/server/README.md#updating",
    });
    expect(status.checkedAt).not.toBeNull();
  });

  it("prefers the version baked into the image over ORCA_VERSION from .env", () => {
    expect(parseConfig({ DATABASE_URL, ORCA_VERSION: "latest", ORCA_BUILD_VERSION: "0.0.9" }).version).toBe("0.0.9");
    expect(parseConfig({ DATABASE_URL, ORCA_VERSION: "0.0.9", ORCA_BUILD_VERSION: "dev" }).version).toBe("0.0.9");
    expect(parseConfig({ DATABASE_URL, ORCA_VERSION: "0.0.9" }).version).toBe("0.0.9");
  });

  it("uses another repository from ORCA_UPDATE_REPOSITORY", async () => {
    const cfg = parseConfig({ DATABASE_URL, ORCA_VERSION: "1.0.0", ORCA_UPDATE_CHECK: "on", ORCA_UPDATE_REPOSITORY: "someone/fork" });
    const { service: s, calls } = service(cfg, [json(release("v1.0.0"))]);
    await s.check();
    expect(calls[0]).toBe("https://api.github.com/repos/someone/fork/releases/latest");
    expect(s.status().state).toBe("current");
    expect(() => parseConfig({ DATABASE_URL, ORCA_UPDATE_REPOSITORY: "not a repo" })).toThrow();
  });

  it("treats 404 (no release yet) as current and errors as failed, keeping a known release", async () => {
    const { service: none } = service(config("0.0.9"), [json({ message: "Not Found" }, 404)]);
    await none.check();
    expect(none.status().state).toBe("current");

    const { service: s } = service(config("0.0.9"), [json({ message: "rate limit" }, 403), json(release("v0.1.0")), json({}, 500)]);
    await s.check();
    expect(s.status()).toMatchObject({ state: "failed", error: "GitHub answered 403" });
    await s.check();
    expect(s.status()).toMatchObject({ state: "available", error: null });
    await s.check();
    expect(s.status()).toMatchObject({ state: "available", latestVersion: "0.1.0", error: "GitHub answered 500" });
  });

  it("shares one request between concurrent checks", async () => {
    const { service: s, calls } = service(config("0.0.9"), [json(release("v0.1.0"))]);
    await Promise.all([s.check(), s.check()]);
    expect(calls).toHaveLength(1);
  });
});
