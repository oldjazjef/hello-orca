import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Update notice for instance admins (`GET /api/admin/update`): the server compares its own version (`ORCA_VERSION`)
// with the latest release on GitHub. The check only reads the public releases API; it sends nothing about the instance.

/** Repository whose releases the update check reads by default. */
export const DEFAULT_UPDATE_REPOSITORY = "oldjazjef/hello-orca";

/** Section of the server documentation (on the default branch of `repository`) that explains the update. */
export function serverUpdateGuideUrl(repository: string): string {
  return `https://github.com/${repository}/blob/main/deploy/server/README.md#updating`;
}

/**
 * - `disabled`: switched off (`ORCA_UPDATE_CHECK=off`).
 * - `pending`: not checked yet (the first check runs shortly after the start).
 * - `current`: the server runs the latest release (or a newer one).
 * - `available`: a newer release exists.
 * - `development`: the server has no release version (e.g. `dev`), so nothing can be compared.
 * - `failed`: the last check failed (no network, rate limit); `error` says why.
 */
export const ServerUpdateState = z.enum(["disabled", "pending", "current", "available", "development", "failed"]);
export type ServerUpdateState = z.infer<typeof ServerUpdateState>;

/** Response of `GET /api/admin/update`. */
export const ServerUpdateStatus = z.object({
  state: ServerUpdateState,
  /** Version of this server (`ORCA_VERSION`). */
  currentVersion: z.string(),
  /** Version of the latest release without "v" (e.g. `1.2.3`); `null` if not known. */
  latestVersion: z.string().nullable(),
  /** Page of the latest release on GitHub; `null` if not known. */
  releaseUrl: z.url().nullable(),
  publishedAt: IsoTimestamp.nullable(),
  /** Time of the last successful or failed check. */
  checkedAt: IsoTimestamp.nullable(),
  error: z.string().nullable(),
  /** Documentation of the update (server, hosts and runner image). */
  guideUrl: z.url(),
});
export type ServerUpdateStatus = z.infer<typeof ServerUpdateStatus>;

/** A release version `X.Y.Z` (optionally with a leading "v"). */
export interface ReleaseVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const RELEASE_VERSION = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;

/** Reads `1.2.3` or `v1.2.3`; anything else (`dev`, `1.2.3-test`, …) is `null`. */
export function parseReleaseVersion(value: string): ReleaseVersion | null {
  const match = RELEASE_VERSION.exec(value.trim());
  if (match === null) {
    return null;
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** Negative if `a` is older than `b`, 0 if equal, positive if newer. */
export function compareReleaseVersions(a: ReleaseVersion, b: ReleaseVersion): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

/** `1.2.3` without "v". */
export function formatReleaseVersion(version: ReleaseVersion): string {
  return `${String(version.major)}.${String(version.minor)}.${String(version.patch)}`;
}
