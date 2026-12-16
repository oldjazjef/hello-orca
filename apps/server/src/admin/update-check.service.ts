import { Inject, Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from "@nestjs/common";
import {
  compareReleaseVersions,
  formatReleaseVersion,
  parseReleaseVersion,
  serverUpdateGuideUrl,
  type ServerUpdateState,
  type ServerUpdateStatus,
} from "@orca/protocol";
import { z } from "zod";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";

/** Delay of the first check after the start, so that the start itself stays fast. */
const FIRST_CHECK_DELAY_MS = 15_000;
const REQUEST_TIMEOUT_MS = 15_000;

/** The fields of `GET /repos/{owner}/{repo}/releases/latest` that the check uses. */
const GitHubRelease = z.object({
  tag_name: z.string(),
  html_url: z.url(),
  published_at: z.string().nullable(),
  draft: z.boolean(),
  prerelease: z.boolean(),
});
type GitHubRelease = z.infer<typeof GitHubRelease>;

/** Injectable for tests; production uses the global `fetch`. */
export const UPDATE_FETCH = Symbol("UPDATE_FETCH");
export type UpdateFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The latest release as far as the check needs it. */
export interface LatestRelease {
  readonly version: string;
  readonly url: string;
  readonly publishedAt: string | null;
}

/** Compares the version of this server with the latest release (pure, for tests). */
export function updateStateFor(currentVersion: string, latest: LatestRelease): ServerUpdateState {
  const current = parseReleaseVersion(currentVersion);
  const newest = parseReleaseVersion(latest.version);
  if (current === null || newest === null) {
    return "development";
  }
  return compareReleaseVersions(newest, current) > 0 ? "available" : "current";
}

/** A release from the API response; drafts, pre-releases and tags that are no release version are ignored. */
export function latestReleaseFrom(body: unknown): LatestRelease | null {
  const parsed = GitHubRelease.safeParse(body);
  if (!parsed.success) {
    return null;
  }
  const release: GitHubRelease = parsed.data;
  const version = parseReleaseVersion(release.tag_name);
  if (release.draft || release.prerelease || version === null) {
    return null;
  }
  const published = release.published_at === null ? null : new Date(release.published_at);
  return {
    version: formatReleaseVersion(version),
    url: release.html_url,
    publishedAt: published === null || Number.isNaN(published.getTime()) ? null : toIso(published),
  };
}

/**
 * Update notice for instance admins: asks the public GitHub releases API every `ORCA_UPDATE_CHECK_INTERVAL_MS`
 * (default 6 h) for the latest release and compares it with `ORCA_VERSION`. No telemetry: the request carries no
 * information about the instance apart from what any HTTP request has (IP address, a fixed User-Agent). Off with
 * `ORCA_UPDATE_CHECK=off` and in tests.
 */
@Injectable()
export class UpdateCheckService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger("UpdateCheck");
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private latest: LatestRelease | null = null;
  private checkedAt: Date | null = null;
  private error: string | null = null;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(UPDATE_FETCH) private readonly fetchFn: UpdateFetch,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.updateCheck.enabled) {
      return;
    }
    this.timer = setTimeout(() => {
      this.tick();
    }, FIRST_CHECK_DELAY_MS);
    this.timer.unref();
  }

  beforeApplicationShutdown(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  status(): ServerUpdateStatus {
    const { enabled, repository } = this.config.updateCheck;
    return {
      state: this.state(),
      currentVersion: this.config.version,
      latestVersion: enabled ? (this.latest?.version ?? null) : null,
      releaseUrl: enabled ? (this.latest?.url ?? null) : null,
      publishedAt: enabled ? (this.latest?.publishedAt ?? null) : null,
      checkedAt: this.checkedAt === null ? null : toIso(this.checkedAt),
      error: this.error,
      guideUrl: serverUpdateGuideUrl(repository),
    };
  }

  /** Checks now (also used by "check again"); concurrent calls share one request. */
  check(): Promise<void> {
    if (!this.config.updateCheck.enabled) {
      return Promise.resolve();
    }
    this.running ??= this.fetchLatest().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private state(): ServerUpdateState {
    if (!this.config.updateCheck.enabled) {
      return "disabled";
    }
    // A known release stays valid when a later check fails (`error` still says so).
    if (this.latest !== null) {
      return updateStateFor(this.config.version, this.latest);
    }
    if (this.error !== null) {
      return "failed";
    }
    return this.checkedAt === null ? "pending" : "current";
  }

  private tick(): void {
    void this.check().finally(() => {
      if (this.timer === undefined) {
        return;
      }
      this.timer = setTimeout(() => {
        this.tick();
      }, this.config.updateCheck.intervalMs);
      this.timer.unref();
    });
  }

  private async fetchLatest(): Promise<void> {
    const url = `https://api.github.com/repos/${this.config.updateCheck.repository}/releases/latest`;
    try {
      const response = await this.fetchFn(url, {
        headers: { accept: "application/vnd.github+json", "user-agent": "hello-orca-server", "x-github-api-version": "2022-11-28" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 404) {
        // No release published yet.
        this.latest = null;
        this.error = null;
      } else if (!response.ok) {
        throw new Error(`GitHub answered ${String(response.status)}`);
      } else {
        this.latest = latestReleaseFrom(await response.json());
        this.error = null;
      }
    } catch (error: unknown) {
      this.error = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Update check failed: ${this.error}`);
    } finally {
      this.checkedAt = new Date();
    }
  }
}
