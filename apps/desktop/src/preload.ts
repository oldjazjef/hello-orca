// Sandboxed preload: Electron only allows require("electron") here, so no local imports
// at runtime; the channel names are literals here and in src/ipc.ts. test/preload.test.ts
// checks that both match.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("orcaDesktop", {
  getConfig: (): Promise<unknown> => ipcRenderer.invoke("orca:get-config"),
  saveServerUrl: (url: string): Promise<unknown> => ipcRenderer.invoke("orca:save-server-url", url),
  testServer: (url: string): Promise<unknown> => ipcRenderer.invoke("orca:test-server", url),
  getMessages: (): Promise<unknown> => ipcRenderer.invoke("orca:get-messages"),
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
