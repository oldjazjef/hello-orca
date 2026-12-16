import { describe, expect, it } from "vitest";
import {
  DesktopUpdater,
  isNewer,
  latestReleaseFrom,
  parseVersion,
  updateModeFor,
  type AutoUpdaterLike,
  type FetchFn,
  type UpdateInfo,
  type UpdateUi,
} from "../src/updates.js";

function release(tag: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const version = tag.replace(/^v/, "");
  return {
    tag_name: tag,
    html_url: `https://github.com/oldjazjef/hello-orca/releases/tag/${tag}`,
    draft: false,
    prerelease: false,
    assets: [
      { name: `Orca-Setup-${version}.exe`, browser_download_url: `https://github.com/dl/Orca-Setup-${version}.exe` },
      { name: `Orca-${version}-universal.dmg`, browser_download_url: `https://github.com/dl/Orca-${version}-universal.dmg` },
      { name: "latest.yml", browser_download_url: "https://github.com/dl/latest.yml" },
    ],
    ...extra,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

class FakeUi implements UpdateUi {
  readonly infos: UpdateInfo[] = [];
  readonly opened: string[] = [];
  readonly asked: string[] = [];
  answer = true;
  askRestart(version: string): Promise<boolean> {
    this.asked.push(`restart ${version}`);
    return Promise.resolve(this.answer);
  }
  askDownload(version: string): Promise<boolean> {
    this.asked.push(`download ${version}`);
    return Promise.resolve(this.answer);
  }
  openExternal(url: string): void {
    this.opened.push(url);
  }
  info(message: UpdateInfo): void {
    this.infos.push(message);
  }
}

class FakeAutoUpdater implements AutoUpdaterLike {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  installs = 0;
  next: { isUpdateAvailable: boolean; updateInfo: { version: string } } | Error = { isUpdateAvailable: false, updateInfo: { version: "1.0.0" } };
  private downloaded: ((version: string) => void) | undefined;
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; updateInfo: { version: string } } | null> {
    return this.next instanceof Error ? Promise.reject(this.next) : Promise.resolve(this.next);
  }
  quitAndInstall(): void {
    this.installs += 1;
  }
  onDownloaded(listener: (version: string) => void): void {
    this.downloaded = listener;
  }
  onError(): void {
    // Errors are only logged.
  }
  emitDownloaded(version: string): void {
    this.downloaded?.(version);
  }
}

const silent = (): void => undefined;

describe("versions and modes", () => {
  it("compares release versions numerically", () => {
    expect(parseVersion("v0.0.10")).toEqual({ major: 0, minor: 0, patch: 10 });
    expect(parseVersion("dev")).toBeNull();
    expect(isNewer("0.0.10", "0.0.9")).toBe(true);
    expect(isNewer("0.0.9", "0.0.9")).toBe(false);
    expect(isNewer("0.0.8", "0.0.9")).toBe(false);
    expect(isNewer("0.1.0", "0.0.0-dev")).toBe(false);
  });

  it("installs on Windows, only notifies elsewhere, and is off in development or by setting", () => {
    expect(updateModeFor("win32", true, {})).toBe("auto");
    expect(updateModeFor("darwin", true, {})).toBe("notify");
    expect(updateModeFor("linux", true, {})).toBe("notify");
    expect(updateModeFor("win32", false, {})).toBe("off");
    expect(updateModeFor("win32", true, { ORCA_DESKTOP_UPDATES: "off" })).toBe("off");
  });

  it("picks the download for the platform and ignores pre-releases", () => {
    expect(latestReleaseFrom(release("v1.2.0"), "darwin")).toEqual({ version: "1.2.0", downloadUrl: "https://github.com/dl/Orca-1.2.0-universal.dmg" });
    expect(latestReleaseFrom(release("v1.2.0"), "win32")?.downloadUrl).toBe("https://github.com/dl/Orca-Setup-1.2.0.exe");
    expect(latestReleaseFrom(release("v1.2.0"), "linux")?.downloadUrl).toBe("https://github.com/oldjazjef/hello-orca/releases/tag/v1.2.0");
    expect(latestReleaseFrom(release("v1.2.0", { assets: [] }), "darwin")?.downloadUrl).toBe("https://github.com/oldjazjef/hello-orca/releases/tag/v1.2.0");
    expect(latestReleaseFrom(release("v1.2.0", { prerelease: true }), "darwin")).toBeNull();
    expect(latestReleaseFrom({ nope: 1 }, "darwin")).toBeNull();
  });
});

describe("DesktopUpdater on macOS (notify)", () => {
  function setup(responses: Response[]): { updater: DesktopUpdater; ui: FakeUi; calls: string[] } {
    const ui = new FakeUi();
    const calls: string[] = [];
    const fetchFn: FetchFn = (url) => {
      calls.push(url);
      const next = responses.shift();
      return next === undefined ? Promise.reject(new Error("offline")) : Promise.resolve(next);
    };
    return { updater: new DesktopUpdater({ mode: "notify", platform: "darwin", currentVersion: "1.0.0", ui, fetchFn, log: silent }), ui, calls };
  }

  it("offers the disk image of a newer release once per version", async () => {
    const { updater, ui, calls } = setup([json(release("v1.1.0")), json(release("v1.1.0")), json(release("v1.1.0"))]);
    await updater.check(false);
    expect(calls).toEqual(["https://api.github.com/repos/oldjazjef/hello-orca/releases/latest"]);
    expect(ui.asked).toEqual(["download 1.1.0"]);
    expect(ui.opened).toEqual(["https://github.com/dl/Orca-1.1.0-universal.dmg"]);
    // The next periodic check does not ask again; the menu does.
    await updater.check(false);
    expect(ui.asked).toHaveLength(1);
    await updater.check(true);
    expect(ui.asked).toHaveLength(2);
  });

  it("opens nothing when the user chooses later", async () => {
    const { updater, ui } = setup([json(release("v1.1.0"))]);
    ui.answer = false;
    await updater.check(false);
    expect(ui.opened).toEqual([]);
  });

  it("stays quiet in the background and answers the menu", async () => {
    const { updater, ui } = setup([json(release("v1.0.0")), json({}, 500), json(release("v1.0.0")), json({}, 403)]);
    await updater.check(false);
    await updater.check(false);
    expect(ui.infos).toEqual([]);
    await updater.check(true);
    await updater.check(true);
    expect(ui.infos).toEqual([
      { kind: "upToDate", version: "1.0.0" },
      { kind: "failed", error: "GitHub answered 403" },
    ]);
  });
});

describe("DesktopUpdater on Windows (auto)", () => {
  function setup(): { updater: DesktopUpdater; ui: FakeUi; auto: FakeAutoUpdater } {
    const ui = new FakeUi();
    const auto = new FakeAutoUpdater();
    const updater = new DesktopUpdater({ mode: "auto", platform: "win32", currentVersion: "1.0.0", ui, autoUpdater: auto, log: silent });
    return { updater, ui, auto };
  }

  it("downloads in the background and offers a restart once the update is ready", async () => {
    const { ui, auto } = setup();
    expect(auto.autoDownload).toBe(true);
    expect(auto.autoInstallOnAppQuit).toBe(true);
    auto.emitDownloaded("1.1.0");
    await Promise.resolve();
    expect(ui.asked).toEqual(["restart 1.1.0"]);
    expect(auto.installs).toBe(1);
  });

  it("installs on quit when the user chooses later, and asks again from the menu", async () => {
    const { updater, ui, auto } = setup();
    ui.answer = false;
    auto.emitDownloaded("1.1.0");
    await Promise.resolve();
    expect(auto.installs).toBe(0);
    ui.answer = true;
    await updater.check(true);
    expect(ui.asked).toEqual(["restart 1.1.0", "restart 1.1.0"]);
    expect(auto.installs).toBe(1);
  });

  it("answers the menu with downloading, up to date or the error", async () => {
    const { updater, ui, auto } = setup();
    auto.next = { isUpdateAvailable: true, updateInfo: { version: "1.1.0" } };
    await updater.check(true);
    auto.next = { isUpdateAvailable: false, updateInfo: { version: "1.0.0" } };
    await updater.check(true);
    auto.next = new Error("net::ERR_INTERNET_DISCONNECTED");
    await updater.check(true);
    await updater.check(false);
    expect(ui.infos).toEqual([
      { kind: "downloading", version: "1.1.0" },
      { kind: "upToDate", version: "1.0.0" },
      { kind: "failed", error: "net::ERR_INTERNET_DISCONNECTED" },
    ]);
  });
});

describe("DesktopUpdater when off", () => {
  it("never checks and explains it in the menu", async () => {
    const ui = new FakeUi();
    const updater = new DesktopUpdater({ mode: "off", platform: "win32", currentVersion: "0.0.0", ui, fetchFn: () => Promise.reject(new Error("must not fetch")) });
    updater.start(0, 10);
    await updater.check(true);
    expect(ui.infos).toEqual([{ kind: "unavailable" }]);
    updater.stop();
  });
});
