import { join } from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  session,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";
import {
  CHANNEL_GET_CONFIG,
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

const APP_USER_MODEL_ID = "ch.orca.desktop";
const CONFIG_FILE_NAME = "config.json";
const ALLOWED_PERMISSIONS = new Set(["notifications", "clipboard-sanitized-write"]);

const RENDERER_DIR = join(__dirname, "renderer");
const PRELOAD_FILE = join(__dirname, "preload.js");

// Fester Datenordner (%APPDATA%\Orca Desktop), unabhängig vom Paketnamen; Entwicklungsläufe getrennt davon.
app.setPath("userData", join(app.getPath("appData"), app.isPackaged ? "Orca Desktop" : "Orca Desktop (Entwicklung)"));

let mainWindow: BrowserWindow | null = null;
/** Gespeicherte Adresse aus config.json (Stand beim Start oder letzten Speichern). */
let storedServerUrl: string | null = null;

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

/** Lädt den Orca-Server, oder die Einstellungen, falls noch keine Adresse gesetzt ist. */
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
    title: "Orca Desktop",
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
  const template: MenuItemConstructorOptions[] = [
    {
      label: "Orca",
      submenu: [
        { label: "Server ändern…", click: openSettings },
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
  }).catch((error: unknown) => {
    console.error("Orca Desktop konnte nicht starten:", error);
    app.quit();
  });
}

if (app.requestSingleInstanceLock()) {
  registerAppHandlers();
} else {
  app.quit();
}
