// Sandboxed preload: Electron erlaubt hier nur require("electron"). Deshalb keine lokalen Importe
// zur Laufzeit; die Kanalnamen stehen als Literale hier und in src/ipc.ts. test/preload.test.ts
// prüft, dass beide übereinstimmen.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("orcaDesktop", {
  getConfig: (): Promise<unknown> => ipcRenderer.invoke("orca:get-config"),
  saveServerUrl: (url: string): Promise<unknown> => ipcRenderer.invoke("orca:save-server-url", url),
  testServer: (url: string): Promise<unknown> => ipcRenderer.invoke("orca:test-server", url),
  retry: (): Promise<unknown> => ipcRenderer.invoke("orca:retry"),
  openSettings: (): Promise<unknown> => ipcRenderer.invoke("orca:open-settings"),
  openLocalServer: (): Promise<unknown> => ipcRenderer.invoke("orca:open-local-server"),
  localServer: (request: unknown): Promise<unknown> => ipcRenderer.invoke("orca:local-server", request),
  onLocalServerOutput: (listener: (line: string) => void): void => {
    ipcRenderer.on("orca:local-server-output", (_event, line: unknown) => {
      if (typeof line === "string") {
        listener(line);
      }
    });
  },
});
