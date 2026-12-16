import { homedir } from "node:os";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  session,
  shell,
  type IpcMainInvokeEvent,
  type MessageBoxOptions,
  type OpenDialogOptions,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";
import {
  CHANNEL_GET_CONFIG,
  CHANNEL_GET_MESSAGES,
  CHANNEL_LOCAL_SERVER,
  CHANNEL_LOCAL_SERVER_OUTPUT,
  CHANNEL_OPEN_LOCAL_SERVER,
  LocalServerRequest,
  LocalServerResponse,
  CHANNEL_OPEN_SETTINGS,
  CHANNEL_RETRY,
  CHANNEL_SAVE_SERVER_URL,
  CHANNEL_TEST_SERVER,
  ServerUrlPayload,
  type ConfigResult,
  type SaveServerUrlResult,
  type TestServerResult,
} from "./ipc.js";
import { flatMessages, getLanguage, resolveLanguage, setLanguage, t } from "./i18n/index.js";
import { normalizeServerUrl, DEFAULT_SERVER_URL, loadConfig, resolveServerUrl, saveConfig } from "./config.js";
import { isAppUrl, isExternalHttpUrl, isLocalRendererUrl } from "./navigation.js";
import { checkServer } from "./server-check.js";
import { handleLocalServerRequest } from "./local-server/handler.js";
import { LocalServerManager } from "./local-server/manager.js";
import { dockerSearchPath } from "./local-server/docker-path.js";
import { resolveServerPaths } from "./local-server/paths.js";
import { NodeCommandRunner } from "./local-server/runner.js";
import { loadSettings } from "./local-server/settings.js";
import { autoUpdater } from "electron-updater";
import { DesktopUpdater, updateModeFor, wrapAutoUpdater, type UpdateInfo, type UpdateUi } from "./updates.js";

const APP_USER_MODEL_ID = "ch.orca.desktop";
const CONFIG_FILE_NAME = "config.json";
const LOCAL_SERVER_SETTINGS_FILE_NAME = "local-server.json";
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write"]);

const RENDERER_DIR = join(__dirname, "renderer");
const PRELOAD_FILE = join(__dirname, "preload.js");

// Fixed data folder (%APPDATA%\Orca Desktop), independent of the package name; development runs use a separate one.
// The folder names are artifact names and stay as they are.
app.setPath("userData", join(app.getPath("appData"), app.isPackaged ? "Orca Desktop" : "Orca Desktop (Entwicklung)"));

// macOS: an app started from the Finder only gets a minimal PATH; add the folders of the common Docker engines
// (Docker Desktop, OrbStack, Rancher Desktop, Colima/Homebrew) so that `docker` and its helpers are found.
if (process.platform === "darwin") {
  process.env["PATH"] = dockerSearchPath(process.env["PATH"], process.platform, homedir());
}

const IS_MAC = process.platform === "darwin";

let mainWindow: BrowserWindow | null = null;
/** Stored address from config.json (as of startup or the last save). */
let storedServerUrl: string | null = null;
let localServer: LocalServerManager | null = null;
let updater: DesktopUpdater | null = null;

function localServerSettingsFile(): string {
  return join(app.getPath("userData"), LOCAL_SERVER_SETTINGS_FILE_NAME);
}

function sendLocalServerOutput(line: string): void {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(CHANNEL_LOCAL_SERVER_OUTPUT, line);
  }
}

function createLocalServerManager(): LocalServerManager {
  const paths = resolveServerPaths({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    distDir: __dirname,
    userDataDir: app.getPath("userData"),
  });
  return new LocalServerManager({
    runner: new NodeCommandRunner(),
    bundleDir: paths.bundleDir,
    serverDir: paths.serverDir,
    appVersion: app.getVersion(),
    onOutput: sendLocalServerOutput,
  });
}

function requireLocalServer(): LocalServerManager {
  localServer ??= createLocalServerManager();
  return localServer;
}

function showLocalServer(win: BrowserWindow): void {
  quietly(win.loadFile(join(RENDERER_DIR, "local-server.html")));
}

/** Opens the status page of the server (`<address>/admin`) in the app window. */
function openServerStatus(): void {
  const target = activeServerUrl();
  if (mainWindow === null) {
    return;
  }
  if (target === null) {
    showSettings(mainWindow);
    return;
  }
  quietly(mainWindow.loadURL(new URL("/admin", target).toString()));
}

/** Takes the address of the local server as the app server and loads it. */
function connectToLocalServer(url: string): { ok: true } | { ok: false; error: string } {
  const normalized = normalizeServerUrl(url);
  if (!normalized.ok) {
    return { ok: false, error: normalized.error };
  }
  saveConfig(configFile(), { serverUrl: normalized.url });
  storedServerUrl = normalized.url;
  if (mainWindow !== null) {
    connect(mainWindow);
  }
  return { ok: true };
}

/** File dialog for the image file (orca-server-image-<version>.tar.gz); `null` if cancelled. */
async function pickImageFile(): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: t("dialog.pickImageTitle"),
    properties: ["openFile"],
    filters: [
      { name: t("dialog.filterDockerImage"), extensions: ["gz", "tgz", "tar"] },
      { name: t("dialog.filterAllFiles"), extensions: ["*"] },
    ],
  };
  const result = mainWindow === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(mainWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function confirmPurge(): Promise<boolean> {
  const options: MessageBoxOptions = {
    type: "warning",
    title: t("dialog.purgeTitle"),
    message: t("dialog.purgeMessage"),
    detail: t("dialog.purgeDetail"),
    buttons: [t("dialog.cancel"), t("dialog.purgeConfirm")],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const result = mainWindow === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(mainWindow, options);
  return result.response === 1;
}

/** Starts the local server when the app starts, if it is set up and "start with the app" is enabled. */
function autostartLocalServer(): void {
  if (!loadSettings(localServerSettingsFile()).autostart) {
    return;
  }
  const manager = requireLocalServer();
  if (!manager.isInstalled()) {
    return;
  }
  void manager.start().then((result) => {
    if (!result.ok) {
      console.error("Autostart of the local server failed:", result.error);
    }
  });
}

/** Message box on the main window (or on its own if there is none). */
async function messageBox(options: MessageBoxOptions): Promise<number> {
  const result = mainWindow === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(mainWindow, options);
  return result.response;
}

function updateInfoText(info: UpdateInfo): string {
  switch (info.kind) {
    case "upToDate":
      return t("updates.upToDate", { version: info.version });
    case "downloading":
      return t("updates.downloading", { version: info.version });
    case "failed":
      return t("updates.failed", { error: info.error });
    case "unavailable":
      return t("updates.unavailable");
  }
}

const updateUi: UpdateUi = {
  async askRestart(version) {
    const response = await messageBox({
      type: "info",
      title: t("updates.title"),
      message: t("updates.restartMessage", { version }),
      detail: t("updates.restartDetail"),
      buttons: [t("updates.restartNow"), t("updates.later")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  },
  async askDownload(version) {
    const response = await messageBox({
      type: "info",
      title: t("updates.title"),
      message: t("updates.downloadMessage", { version }),
      detail: t("updates.downloadDetail", { current: app.getVersion() }),
      buttons: [t("updates.download"), t("updates.later")],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  },
  openExternal(url) {
    if (isExternalHttpUrl(url)) {
      void shell.openExternal(url);
    }
  },
  info(info) {
    void messageBox({
      type: info.kind === "failed" ? "warning" : "info",
      title: t("updates.title"),
      message: updateInfoText(info),
      buttons: [t("updates.ok")],
      noLink: true,
    });
  },
};

/** Windows: electron-updater installs new releases; macOS: notice with the download (see updates.ts). */
function startUpdater(): void {
  const mode = updateModeFor(process.platform, app.isPackaged, process.env);
  updater = new DesktopUpdater({
    mode,
    platform: process.platform,
    currentVersion: app.getVersion(),
    ui: updateUi,
    ...(mode === "auto" ? { autoUpdater: wrapAutoUpdater(autoUpdater) } : {}),
  });
  updater.start();
}

function configFile(): string {
  return join(app.getPath("userData"), CONFIG_FILE_NAME);
}

/** The address the app connects to (the environment variable takes precedence). */
function activeServerUrl(): string | null {
  return resolveServerUrl(storedServerUrl, process.env["ORCA_SERVER_URL"]);
}

function currentServerOrigin(): string {
  return activeServerUrl() ?? "";
}

/** Failed loads are reported by did-fail-load, so the promise must not stay unhandled. */
function quietly(loading: Promise<void>): void {
  loading.catch(() => undefined);
}

function showSettings(win: BrowserWindow): void {
  quietly(win.loadFile(join(RENDERER_DIR, "settings.html")));
}

function showOffline(win: BrowserWindow, url: string, error: string): void {
  quietly(win.loadFile(join(RENDERER_DIR, "offline.html"), { query: { url, error } }));
}

/** Loads the hello-orca server, or the settings if no address is set yet. */
function connect(win: BrowserWindow): void {
  const target = activeServerUrl();
  if (target === null) {
    showSettings(win);
    return;
  }
  quietly(win.loadURL(target));
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "hello-orca Desktop",
    show: false,
    webPreferences: {
      preload: PRELOAD_FILE,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  win.once("ready-to-show", () => {
    win.show();
  });

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  // Load errors of the main page (e.g. server not started) show the offline view instead of a white page.
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || validatedUrl.startsWith("file:")) {
      // -3 = aborted, e.g. by another navigation.
      return;
    }
    showOffline(win, validatedUrl, errorDescription);
  });

  return win;
}

/** Only the app's own settings and offline pages may use the IPC channels. */
function assertLocalSender(event: IpcMainInvokeEvent): void {
  const frame = event.senderFrame;
  if (frame === null || !isLocalRendererUrl(frame.url, RENDERER_DIR)) {
    throw new Error(t("errors.ipcForbidden"));
  }
}

function registerIpc(): void {
  ipcMain.handle(CHANNEL_GET_CONFIG, (event): ConfigResult => {
    assertLocalSender(event);
    return { serverUrl: storedServerUrl, defaultUrl: DEFAULT_SERVER_URL };
  });

  ipcMain.handle(CHANNEL_SAVE_SERVER_URL, (event, payload: unknown): SaveServerUrlResult => {
    assertLocalSender(event);
    const url = ServerUrlPayload.safeParse(payload);
    if (!url.success) {
      return { ok: false, error: t("errors.invalidInput") };
    }
    const normalized = normalizeServerUrl(url.data);
    if (!normalized.ok) {
      return { ok: false, error: normalized.error };
    }
    saveConfig(configFile(), { serverUrl: normalized.url });
    storedServerUrl = normalized.url;
    if (mainWindow !== null) {
      connect(mainWindow);
    }
    return { ok: true };
  });

  ipcMain.handle(CHANNEL_TEST_SERVER, async (event, payload: unknown): Promise<TestServerResult> => {
    assertLocalSender(event);
    const url = ServerUrlPayload.safeParse(payload);
    if (!url.success) {
      return { ok: false, error: t("errors.invalidInput") };
    }
    const normalized = normalizeServerUrl(url.data);
    if (!normalized.ok) {
      return { ok: false, error: normalized.error };
    }
    return checkServer(normalized.url);
  });

  ipcMain.handle(CHANNEL_GET_MESSAGES, (event): { language: string; messages: Record<string, string> } => {
    assertLocalSender(event);
    const language = getLanguage();
    return { language, messages: flatMessages(language) };
  });

  ipcMain.handle(CHANNEL_RETRY, (event): void => {
    assertLocalSender(event);
    if (mainWindow !== null) {
      connect(mainWindow);
    }
  });

  ipcMain.handle(CHANNEL_OPEN_LOCAL_SERVER, (event): void => {
    assertLocalSender(event);
    if (mainWindow !== null) {
      showLocalServer(mainWindow);
    }
  });

  ipcMain.handle(CHANNEL_LOCAL_SERVER, async (event, payload: unknown): Promise<LocalServerResponse> => {
    assertLocalSender(event);
    const request = LocalServerRequest.safeParse(payload);
    if (!request.success) {
      return { kind: "error", error: request.error.issues[0]?.message ?? t("errors.invalidInput") };
    }
    const response = await handleLocalServerRequest(request.data, {
      manager: requireLocalServer(),
      settingsFile: localServerSettingsFile(),
      appVersion: app.getVersion(),
      pickImageFile,
      confirmPurge,
      connect: connectToLocalServer,
    });
    // The response is validated before sending so the page only sees valid shapes.
    const checked = LocalServerResponse.safeParse(response);
    return checked.success ? checked.data : { kind: "error", error: t("errors.invalidResponse") };
  });

  ipcMain.handle(CHANNEL_OPEN_SETTINGS, (event): void => {
    assertLocalSender(event);
    if (mainWindow !== null) {
      showSettings(mainWindow);
    }
  });
}

/** Opens external links in the browser; inside the app only the origin of the server is allowed. */
function guardNavigation(contents: WebContents): void {
  const guard = (event: { preventDefault: () => void }, url: string): void => {
    if (isAppUrl(url, currentServerOrigin()) || isLocalRendererUrl(url, RENDERER_DIR)) {
      return;
    }
    event.preventDefault();
    if (isExternalHttpUrl(url)) {
      void shell.openExternal(url);
    }
  };
  contents.on("will-navigate", (event, url) => {
    guard(event, url);
  });
  contents.on("will-redirect", (event, url) => {
    guard(event, url);
  });
}

function buildMenuTemplate(): MenuItemConstructorOptions[] {
  const openSettings = (): void => {
    if (mainWindow !== null) {
      showSettings(mainWindow);
    }
  };
  const openLocalServer = (): void => {
    if (mainWindow !== null) {
      showLocalServer(mainWindow);
    }
  };
  // On macOS the first menu is the app menu: it also gets About, Hide and the other standard entries.
  const macAppItems: MenuItemConstructorOptions[] = IS_MAC
    ? [
        { label: t("menu.about"), role: "about" },
        { type: "separator" },
      ]
    : [];
  const macHideItems: MenuItemConstructorOptions[] = IS_MAC
    ? [
        { type: "separator" },
        { label: t("menu.hide"), role: "hide" },
        { label: t("menu.hideOthers"), role: "hideOthers" },
        { label: t("menu.showAll"), role: "unhide" },
      ]
    : [];
  const template: MenuItemConstructorOptions[] = [
    {
      label: "hello-orca",
      submenu: [
        ...macAppItems,
        { label: t("menu.changeServer"), click: openSettings },
        { label: t("menu.localServer"), click: openLocalServer },
        { label: t("menu.openServerStatus"), click: openServerStatus },
        { label: t("menu.checkForUpdates"), click: () => { void updater?.check(true); } },
        { label: t("menu.reload"), role: "reload" },
        { label: t("menu.devTools"), role: "toggleDevTools" },
        ...macHideItems,
        { type: "separator" },
        { label: t("menu.quit"), accelerator: "CmdOrCtrl+Q", click: () => { app.quit(); } },
      ],
    },
    {
      label: t("menu.edit"),
      submenu: [
        { label: t("menu.undo"), role: "undo" },
        { label: t("menu.redo"), role: "redo" },
        { type: "separator" },
        { label: t("menu.cut"), role: "cut" },
        { label: t("menu.copy"), role: "copy" },
        { label: t("menu.paste"), role: "paste" },
        { label: t("menu.selectAll"), role: "selectAll" },
      ],
    },
    {
      label: t("menu.view"),
      submenu: [
        { label: t("menu.zoomIn"), role: "zoomIn" },
        { label: t("menu.zoomOut"), role: "zoomOut" },
        { label: t("menu.resetZoom"), role: "resetZoom" },
      ],
    },
  ];
  if (IS_MAC) {
    // Window menu as macOS users expect it (minimize, zoom, ⌘W closes the window).
    template.push({
      label: t("menu.window"),
      submenu: [
        { label: t("menu.minimize"), role: "minimize" },
        { label: t("menu.zoom"), role: "zoom" },
        { label: t("menu.closeWindow"), role: "close" },
        { type: "separator" },
        { label: t("menu.bringAllToFront"), role: "front" },
      ],
    });
  }
  return template;
}

function registerAppHandlers(): void {
  if (process.platform === "win32") {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }

  app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (isExternalHttpUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });
    guardNavigation(contents);
    contents.on("will-attach-webview", (event) => {
      event.preventDefault();
    });
  });

  app.on("second-instance", () => {
    if (mainWindow !== null) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.on("window-all-closed", () => {
    // macOS convention: the app stays in the Dock after the last window is closed; a click on the icon reopens it.
    if (!IS_MAC) {
      app.quit();
    }
  });

  app.on("activate", () => {
    if (mainWindow === null && app.isReady()) {
      mainWindow = createWindow();
      connect(mainWindow);
    }
  });

  void app.whenReady().then(() => {
    // Language of all texts: German for German locales, otherwise English.
    setLanguage(resolveLanguage(app.getLocale()));
    storedServerUrl = loadConfig(configFile())?.serverUrl ?? null;
    // Only allow notifications and clipboard; everything else is denied.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission));
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate()));
    registerIpc();
    mainWindow = createWindow();
    connect(mainWindow);
    autostartLocalServer();
    startUpdater();
  }).catch((error: unknown) => {
    console.error("hello-orca Desktop failed to start:", error);
    app.quit();
  });
}

if (app.requestSingleInstanceLock()) {
  registerAppHandlers();
} else {
  app.quit();
}
