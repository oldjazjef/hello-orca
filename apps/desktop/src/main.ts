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
import { normalizeServerUrl, DEFAULT_SERVER_URL, loadConfig, resolveServerUrl, saveConfig } from "./config.js";
import { isAppUrl, isExternalHttpUrl, isLocalRendererUrl } from "./navigation.js";
import { checkServer } from "./server-check.js";
import { handleLocalServerRequest } from "./local-server/handler.js";
import { LocalServerManager } from "./local-server/manager.js";
import { resolveServerPaths } from "./local-server/paths.js";
import { NodeCommandRunner } from "./local-server/runner.js";
import { loadSettings } from "./local-server/settings.js";

const APP_USER_MODEL_ID = "ch.orca.desktop";
const CONFIG_FILE_NAME = "config.json";
const LOCAL_SERVER_SETTINGS_FILE_NAME = "local-server.json";
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write"]);

const RENDERER_DIR = join(__dirname, "renderer");
const PRELOAD_FILE = join(__dirname, "preload.js");

// Fester Datenordner (%APPDATA%\Orca Desktop), unabhängig vom Paketnamen; Entwicklungsläufe getrennt davon.
app.setPath("userData", join(app.getPath("appData"), app.isPackaged ? "Orca Desktop" : "Orca Desktop (Entwicklung)"));

let mainWindow: BrowserWindow | null = null;
/** Gespeicherte Adresse aus config.json (Stand beim Start oder letzten Speichern). */
let storedServerUrl: string | null = null;
let localServer: LocalServerManager | null = null;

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

/** Die Statusseite des Servers (`<Adresse>/admin`) im App-Fenster öffnen. */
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

/** Übernimmt die Adresse des lokalen Servers als Server der App und lädt sie. */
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

/** Dateidialog für die Image-Datei (orca-server-image-<version>.tar.gz); `null`, wenn abgebrochen. */
async function pickImageFile(): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: "Server-Image wählen",
    properties: ["openFile"],
    filters: [
      { name: "Docker-Image (*.tar.gz, *.tar)", extensions: ["gz", "tgz", "tar"] },
      { name: "Alle Dateien", extensions: ["*"] },
    ],
  };
  const result = mainWindow === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(mainWindow, options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function confirmPurge(): Promise<boolean> {
  const options: MessageBoxOptions = {
    type: "warning",
    title: "Daten löschen",
    message: "Alle Daten des lokalen Servers unwiderruflich löschen?",
    detail: "Datenbank, Dateien und Zertifikate (Docker-Volumes) werden gelöscht. Das lässt sich nicht rückgängig machen.",
    buttons: ["Abbrechen", "Alles löschen"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const result = mainWindow === null ? await dialog.showMessageBox(options) : await dialog.showMessageBox(mainWindow, options);
  return result.response === 1;
}

/** Beim Start der App den lokalen Server starten, falls eingerichtet und «Mitstarten» aktiv ist. */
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
      console.error("Autostart des lokalen Servers fehlgeschlagen:", result.error);
    }
  });
}

function configFile(): string {
  return join(app.getPath("userData"), CONFIG_FILE_NAME);
}

/** Die Adresse, mit der verbunden wird (Umgebungsvariable hat Vorrang). */
function activeServerUrl(): string | null {
  return resolveServerUrl(storedServerUrl, process.env["ORCA_SERVER_URL"]);
}

function currentServerOrigin(): string {
  return activeServerUrl() ?? "";
}

/** Fehlgeschlagene Ladevorgänge meldet did-fail-load; die Promise darf deshalb nicht unbehandelt bleiben. */
function quietly(loading: Promise<void>): void {
  loading.catch(() => undefined);
}

function showSettings(win: BrowserWindow): void {
  quietly(win.loadFile(join(RENDERER_DIR, "settings.html")));
}

function showOffline(win: BrowserWindow, url: string, error: string): void {
  quietly(win.loadFile(join(RENDERER_DIR, "offline.html"), { query: { url, error } }));
}

/** Lädt den hello-orca-Server, oder die Einstellungen, falls noch keine Adresse gesetzt ist. */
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

  // Ladefehler der Hauptseite (z. B. Server nicht gestartet) statt weisser Seite die Offline-Ansicht.
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || validatedUrl.startsWith("file:")) {
      // -3 = abgebrochen, z. B. durch eine weitere Navigation.
      return;
    }
    showOffline(win, validatedUrl, errorDescription);
  });

  return win;
}

/** Nur die eigenen Einstellungs- und Offline-Seiten dürfen die IPC-Kanäle nutzen. */
function assertLocalSender(event: IpcMainInvokeEvent): void {
  const frame = event.senderFrame;
  if (frame === null || !isLocalRendererUrl(frame.url, RENDERER_DIR)) {
    throw new Error("IPC aus diesem Kontext ist nicht erlaubt.");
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
      return { ok: false, error: "Ungültige Eingabe." };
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
      return { ok: false, error: "Ungültige Eingabe." };
    }
    const normalized = normalizeServerUrl(url.data);
    if (!normalized.ok) {
      return { ok: false, error: normalized.error };
    }
    return checkServer(normalized.url);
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
      return { kind: "error", error: request.error.issues[0]?.message ?? "Ungültige Eingabe." };
    }
    const response = await handleLocalServerRequest(request.data, {
      manager: requireLocalServer(),
      settingsFile: localServerSettingsFile(),
      appVersion: app.getVersion(),
      pickImageFile,
      confirmPurge,
      connect: connectToLocalServer,
    });
    // Die Antwort wird vor dem Senden geprüft, damit die Seite nur gültige Formen sieht.
    const checked = LocalServerResponse.safeParse(response);
    return checked.success ? checked.data : { kind: "error", error: "Interner Fehler: ungültige Antwort." };
  });

  ipcMain.handle(CHANNEL_OPEN_SETTINGS, (event): void => {
    assertLocalSender(event);
    if (mainWindow !== null) {
      showSettings(mainWindow);
    }
  });
}

/** Externe Links im Browser öffnen, innerhalb der App nur die Origin des Servers erlauben. */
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
  const template: MenuItemConstructorOptions[] = [
    {
      label: "hello-orca",
      submenu: [
        { label: "Server ändern…", click: openSettings },
        { label: "Lokaler Server…", click: openLocalServer },
        { label: "Server-Status öffnen", click: openServerStatus },
        { label: "Neu laden", role: "reload" },
        { label: "Entwicklertools", role: "toggleDevTools" },
        { type: "separator" },
        { label: "Beenden", accelerator: "CmdOrCtrl+Q", click: () => { app.quit(); } },
      ],
    },
    {
      label: "Bearbeiten",
      submenu: [
        { label: "Rückgängig", role: "undo" },
        { label: "Wiederholen", role: "redo" },
        { type: "separator" },
        { label: "Ausschneiden", role: "cut" },
        { label: "Kopieren", role: "copy" },
        { label: "Einfügen", role: "paste" },
        { label: "Alles auswählen", role: "selectAll" },
      ],
    },
    {
      label: "Ansicht",
      submenu: [
        { label: "Vergrössern", role: "zoomIn" },
        { label: "Verkleinern", role: "zoomOut" },
        { label: "Zoom zurücksetzen", role: "resetZoom" },
      ],
    },
  ];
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
    app.quit();
  });

  void app.whenReady().then(() => {
    storedServerUrl = loadConfig(configFile())?.serverUrl ?? null;
    // Nur Benachrichtigungen und Zwischenablage erlauben, alles andere wird abgelehnt.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission));
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate()));
    registerIpc();
    mainWindow = createWindow();
    connect(mainWindow);
    autostartLocalServer();
  }).catch((error: unknown) => {
    console.error("hello-orca Desktop konnte nicht starten:", error);
    app.quit();
  });
}

if (app.requestSingleInstanceLock()) {
  registerAppHandlers();
} else {
  app.quit();
}
