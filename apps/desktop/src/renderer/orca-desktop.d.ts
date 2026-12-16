// Types of the bridge from src/preload.ts. The renderer scripts are classic scripts without
// imports (file:// pages do not load ES modules), so the types live here.
interface OrcaDesktopApi {
  getConfig(): Promise<unknown>;
  saveServerUrl(url: string): Promise<unknown>;
  testServer(url: string): Promise<unknown>;
  getMessages(): Promise<unknown>;
  retry(): Promise<unknown>;
  openSettings(): Promise<unknown>;
  openLocalServer(): Promise<unknown>;
  localServer(request: unknown): Promise<unknown>;
  onLocalServerOutput(listener: (line: string) => void): void;
}

type MessageKey = import("../i18n/index.js").MessageKey;

/** Translation helper of the renderer pages (src/renderer/i18n.ts). */
interface OrcaI18n {
  /** Loads the messages of the active language and translates all `data-i18n*` elements. */
  init: () => Promise<void>;
  t: (key: MessageKey, params?: Readonly<Record<string, string | number>>) => string;
}

interface Window {
  orcaDesktop: OrcaDesktopApi;
  orcaI18n: OrcaI18n;
}
