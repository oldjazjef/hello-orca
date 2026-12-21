import { createHash, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type ConnectorPackage, ConnectorManifest } from "@orca/protocol";
import { z } from "zod";
import type { Connector, ConnectorContext } from "./types.js";
import { ConnectorError } from "./types.js";

// External connectors (npm or GitHub) run only after an instance admin approved the exact package: spec, version and the integrity hash of
// the packed tarball. The container packs the package, compares the hash with the approved one and only then installs and loads it.
// Dependencies of the package are installed from the registry without a pin; a connector that ships as one bundled file
// (no runtime dependencies) is therefore the safest form.

/** Integrity string (`sha512-<base64>`) of the bytes of a tarball, as npm writes it. */
export function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** Constant-time comparison of two integrity strings. */
export function integrityMatches(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** What `npm pack`/`npm install` get as the package argument. */
export function packageArgument(pkg: Exclude<ConnectorPackage, { origin: "builtin" }>): string {
  return pkg.origin === "npm" ? `${pkg.spec}@${pkg.version}` : `github:${pkg.spec}#${pkg.version}`;
}

const LoadedConnector = z.object({
  manifest: ConnectorManifest,
  run: z.custom<Connector["run"]>((value) => typeof value === "function"),
  fetchOne: z.custom<Connector["fetchOne"]>((value) => value === undefined || typeof value === "function").optional(),
});

/**
 * Checks a loaded module: it must export `connector` with a valid manifest and a `run` function, and the manifest must announce the approved
 * connector ID (and, for npm, the approved version). Returns a connector or throws a message for the run log.
 */
export function acceptLoaded(moduleExports: unknown, expected: { readonly connectorId: string; readonly version: string; readonly origin: "npm" | "github" }, installedVersion: string | undefined): Connector {
  const candidate = z.object({ connector: LoadedConnector }).safeParse(moduleExports);
  if (!candidate.success) {
    throw new ConnectorError("The package does not export a `connector` with a manifest and a run function.");
  }
  const { manifest, run, fetchOne } = candidate.data.connector;
  if (manifest.id !== expected.connectorId) {
    throw new ConnectorError(`The package announces the connector "${manifest.id}", but "${expected.connectorId}" was approved.`);
  }
  if (expected.origin === "npm" && installedVersion !== expected.version) {
    throw new ConnectorError(`The installed version ${installedVersion ?? "(unknown)"} is not the approved version ${expected.version}.`);
  }
  return {
    manifest,
    run: (ctx: ConnectorContext) => run.call(candidate.data.connector, ctx),
    ...(fetchOne === undefined ? {} : { fetchOne: (ctx: ConnectorContext, externalId: string) => fetchOne.call(candidate.data.connector, ctx, externalId) }),
  };
}

function exec(command: string, args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, [...args], { cwd, timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false" } }, (error, stdout, stderr) => {
      if (error === null) {
        resolve(stdout);
      } else {
        reject(new ConnectorError(`${command} ${args[0] ?? ""} failed: ${stderr.trim().split("\n").slice(-3).join(" ")}`));
      }
    });
  });
}

const PackageJson = z.object({ name: z.string().optional(), version: z.string().optional(), main: z.string().optional(), exports: z.unknown().optional() });

/** Packs, verifies, installs and loads an approved external connector in a temporary folder. */
export async function loadExternalConnector(pkg: Exclude<ConnectorPackage, { origin: "builtin" }>, connectorId: string): Promise<Connector> {
  const directory = await mkdtemp(join(tmpdir(), "orca-connector-"));
  await exec("npm", ["pack", packageArgument(pkg), "--ignore-scripts", "--pack-destination", directory, "--silent"], directory);
  const tarball = (await readdir(directory)).find((name) => name.endsWith(".tgz"));
  if (tarball === undefined) {
    throw new ConnectorError("npm did not produce a package file.");
  }
  const actual = integrityOf(await readFile(join(directory, tarball)));
  if (!integrityMatches(actual, pkg.integrity)) {
    throw new ConnectorError("The package does not match the approved integrity hash. It was not installed. Ask an instance admin to approve it again.");
  }
  await exec("npm", ["install", "--ignore-scripts", "--no-package-lock", "--omit=dev", join(directory, tarball)], directory);
  const names = await readdir(join(directory, "node_modules"));
  const installed = names.find((name) => !name.startsWith(".") && !name.startsWith("@")) ?? names.find((name) => name.startsWith("@"));
  if (installed === undefined) {
    throw new ConnectorError("The package did not install.");
  }
  const root = installed.startsWith("@") ? join(directory, "node_modules", installed, (await readdir(join(directory, "node_modules", installed)))[0] ?? "") : join(directory, "node_modules", installed);
  const manifest = PackageJson.parse(JSON.parse(await readFile(join(root, "package.json"), "utf8")));
  const entry = join(root, manifest.main ?? "index.js");
  const loaded: unknown = await import(pathToFileURL(entry).href);
  return acceptLoaded(loaded, { connectorId, version: pkg.version, origin: pkg.origin }, manifest.version);
}
