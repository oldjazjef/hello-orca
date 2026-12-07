// Typen der Brücke aus src/preload.ts. Die Renderer-Skripte sind klassische Skripte ohne
// Importe (file://-Seiten laden keine ES-Module), daher stehen die Typen hier.
interface OrcaDesktopApi {
  getConfig(): Promise<unknown>;
  saveServerUrl(url: string): Promise<unknown>;
  testServer(url: string): Promise<unknown>;
  retry(): Promise<unknown>;
  openSettings(): Promise<unknown>;
}

interface Window {
  orcaDesktop: OrcaDesktopApi;
}
