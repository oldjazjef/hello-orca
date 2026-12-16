import { z } from "zod";

// Updates of the desktop app itself.
//
// - Windows (installed with the NSIS installer): electron-updater downloads a newer release from GitHub in the background
//   (`latest.yml` on the release) and installs it on the next quit; once downloaded, the app offers a restart.
// - macOS (and any other platform): the app is not signed with a Developer ID, and Squirrel.Mac only installs signed
//   updates. The app therefore only asks the public GitHub releases API and offers the download of the new disk image.
// - Development runs (not packaged) and `ORCA_DESKTOP_UPDATES=off`: no check.
//
// No telemetry: the requests only go to GitHub and carry nothing about the user.

/** Repository whose releases contain the desktop app. */
export const UPDATE_REPOSITORY = "oldjazjef/hello-orca";
/** First check after the start, then every 6 hours. */
export const FIRST_CHECK_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

/** `auto`: download and install (Windows); `notify`: only point to the download; `off`: no check. */
export type UpdateMode = "auto" | "notify" | "off";

export function updateModeFor(platform: NodeJS.Platform, isPackaged: boolean, env: Readonly<Record<string, string | undefined>>): UpdateMode {
  const setting = env["ORCA_DESKTOP_UPDATES"]?.trim().toLowerCase();
  if (!isPackaged || setting === "off" || setting === "false" || setting === "0") {
    return "off";
  }
  return platform === "win32" ? "auto" : "notify";
}

interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

/** `1.2.3` or `v1.2.3`; anything else is `null`. */
export function parseVersion(value: string): Version | null {
  const match = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(value.trim());
  return match === null ? null : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** `latest` is a newer release version than `current`. */
export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (a === null || b === null) {
    return false;
  }
  return (a.major - b.major || a.minor - b.minor || a.patch - b.patch) > 0;
}

const GitHubRelease = z.object({
  tag_name: z.string(),
  html_url: z.url(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.url() })),
});

export interface LatestRelease {
  /** Without "v". */
  readonly version: string;
  /** Download of the file for this platform, otherwise the release page. */
  readonly downloadUrl: string;
}

/** Name of the release file for the platform (see electron-builder.config.cjs); `null`: the release page. */
function assetMatcher(platform: NodeJS.Platform): ((name: string) => boolean) | null {
  if (platform === "darwin") {
    return (name) => name.endsWith("-universal.dmg");
  }
  if (platform === "win32") {
    return (name) => /^Orca-Setup-.*\.exe$/.test(name);
  }
  return null;
}

/** The latest release from the API response; `null` for drafts, pre-releases and unexpected answers. */
export function latestReleaseFrom(body: unknown, platform: NodeJS.Platform): LatestRelease | null {
  const parsed = GitHubRelease.safeParse(body);
  if (!parsed.success || parsed.data.draft || parsed.data.prerelease) {
    return null;
  }
  const version = parseVersion(parsed.data.tag_name);
  if (version === null) {
    return null;
  }
  const matches = assetMatcher(platform);
  const asset = matches === null ? undefined : parsed.data.assets.find((entry) => matches(entry.name));
  return {
    version: `${String(version.major)}.${String(version.minor)}.${String(version.patch)}`,
    downloadUrl: asset?.browser_download_url ?? parsed.data.html_url,
  };
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** The part of electron-updater's `autoUpdater` that is used (replaceable in tests). */
export interface AutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<{ readonly isUpdateAvailable: boolean; readonly updateInfo: { readonly version: string } } | null>;
  quitAndInstall(): void;
  onDownloaded(listener: (version: string) => void): void;
  onError(listener: (error: Error) => void): void;
}

/** Narrow view on electron-updater's `autoUpdater` (an EventEmitter with typed events). */
export interface ElectronAutoUpdater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<{ readonly isUpdateAvailable: boolean; readonly updateInfo: { readonly version: string } } | null>;
  quitAndInstall(): void;
  on(event: "update-downloaded", listener: (info: { readonly version: string }) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export function wrapAutoUpdater(updater: ElectronAutoUpdater): AutoUpdaterLike {
  return {
    get autoDownload() {
      return updater.autoDownload;
    },
    set autoDownload(value: boolean) {
      updater.autoDownload = value;
    },
    get autoInstallOnAppQuit() {
      return updater.autoInstallOnAppQuit;
    },
    set autoInstallOnAppQuit(value: boolean) {
      updater.autoInstallOnAppQuit = value;
    },
    checkForUpdates: () => updater.checkForUpdates(),
    quitAndInstall: () => {
      updater.quitAndInstall();
    },
    onDownloaded: (listener) => {
      updater.on("update-downloaded", (info) => {
        listener(info.version);
      });
    },
    onError: (listener) => {
      updater.on("error", listener);
    },
  };
}

/** Dialogs; implemented in main.ts with Electron's message boxes. */
export interface UpdateUi {
  /** Windows: the update is downloaded. `true`: restart and install now. */
  askRestart(version: string): Promise<boolean>;
  /** macOS: a newer release exists. `true`: open the download. */
  askDownload(version: string): Promise<boolean>;
  openExternal(url: string): void;
  /** Answer to "Check for updates…" from the menu. */
  info(message: UpdateInfo): void;
}

export type UpdateInfo =
  | { readonly kind: "upToDate"; readonly version: string }
  | { readonly kind: "downloading"; readonly version: string }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "unavailable" };

export interface DesktopUpdaterDeps {
  readonly mode: UpdateMode;
  readonly platform: NodeJS.Platform;
  readonly currentVersion: string;
  readonly ui: UpdateUi;
  readonly fetchFn?: FetchFn;
  /** Only needed in the mode `auto`. */
  readonly autoUpdater?: AutoUpdaterLike;
  readonly repository?: string;
  readonly log?: (message: string) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class DesktopUpdater {
  private timer: NodeJS.Timeout | undefined;
  private downloadedVersion: string | null = null;
  /** Version the user was last told about (notify mode): asked once per version, unless they check by hand. */
  private announcedVersion: string | null = null;
  private asking = false;

  constructor(private readonly deps: DesktopUpdaterDeps) {
    const updater = deps.autoUpdater;
    if (deps.mode === "auto" && updater !== undefined) {
      updater.autoDownload = true;
      updater.autoInstallOnAppQuit = true;
      updater.onDownloaded((version) => {
        this.downloadedVersion = version;
        void this.offerRestart(version);
      });
      updater.onError((error) => {
        this.log(`Update failed: ${error.message}`);
      });
    }
  }

  /** Periodic check: shortly after the start, then every 6 hours. */
  start(firstDelayMs: number = FIRST_CHECK_DELAY_MS, intervalMs: number = CHECK_INTERVAL_MS): void {
    if (this.deps.mode === "off" || this.timer !== undefined) {
      return;
    }
    const schedule = (delay: number): void => {
      this.timer = setTimeout(() => {
        void this.check(false).finally(() => {
          if (this.timer !== undefined) {
            schedule(intervalMs);
          }
        });
      }, delay);
      this.timer.unref();
    };
    schedule(firstDelayMs);
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  /** `manual`: from the menu; then every result is shown, otherwise only a newer version. */
  async check(manual: boolean): Promise<void> {
    switch (this.deps.mode) {
      case "off":
        if (manual) {
          this.deps.ui.info({ kind: "unavailable" });
        }
        return;
      case "auto":
        return this.checkAuto(manual);
      case "notify":
        return this.checkNotify(manual);
    }
  }

  private async checkAuto(manual: boolean): Promise<void> {
    const updater = this.deps.autoUpdater;
    if (updater === undefined) {
      return;
    }
    if (this.downloadedVersion !== null) {
      if (manual) {
        await this.offerRestart(this.downloadedVersion);
      }
      return;
    }
    try {
      const result = await updater.checkForUpdates();
      if (!manual) {
        return;
      }
      if (result?.isUpdateAvailable === true) {
        this.deps.ui.info({ kind: "downloading", version: result.updateInfo.version });
      } else {
        this.deps.ui.info({ kind: "upToDate", version: this.deps.currentVersion });
      }
    } catch (error: unknown) {
      this.log(`Update check failed: ${errorText(error)}`);
      if (manual) {
        this.deps.ui.info({ kind: "failed", error: errorText(error) });
      }
    }
  }

  private async checkNotify(manual: boolean): Promise<void> {
    let latest: LatestRelease | null;
    try {
      latest = await this.fetchLatest();
    } catch (error: unknown) {
      this.log(`Update check failed: ${errorText(error)}`);
      if (manual) {
        this.deps.ui.info({ kind: "failed", error: errorText(error) });
      }
      return;
    }
    if (latest === null || !isNewer(latest.version, this.deps.currentVersion)) {
      if (manual) {
        this.deps.ui.info({ kind: "upToDate", version: this.deps.currentVersion });
      }
      return;
    }
    if (!manual && latest.version === this.announcedVersion) {
      return;
    }
    this.announcedVersion = latest.version;
    if (this.asking) {
      return;
    }
    this.asking = true;
    try {
      if (await this.deps.ui.askDownload(latest.version)) {
        this.deps.ui.openExternal(latest.downloadUrl);
      }
    } finally {
      this.asking = false;
    }
  }

  private async fetchLatest(): Promise<LatestRelease | null> {
    const fetchFn = this.deps.fetchFn ?? fetch;
    const response = await fetchFn(`https://api.github.com/repos/${this.deps.repository ?? UPDATE_REPOSITORY}/releases/latest`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "hello-orca-desktop" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`GitHub answered ${String(response.status)}`);
    }
    return latestReleaseFrom(await response.json(), this.deps.platform);
  }

  private async offerRestart(version: string): Promise<void> {
    if (this.asking) {
      return;
    }
    this.asking = true;
    try {
      if (await this.deps.ui.askRestart(version)) {
        this.deps.autoUpdater?.quitAndInstall();
      }
    } finally {
      this.asking = false;
    }
  }

  private log(message: string): void {
    (this.deps.log ?? console.warn)(message);
  }
}
