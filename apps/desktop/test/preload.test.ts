import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as ipc from "../src/ipc.js";

const preloadSource = readFileSync(join(__dirname, "..", "src", "preload.ts"), "utf8");

describe("preload", () => {
  it("nutzt dieselben Kanalnamen wie src/ipc.ts", () => {
    const channels = [
      ipc.CHANNEL_GET_CONFIG,
      ipc.CHANNEL_SAVE_SERVER_URL,
      ipc.CHANNEL_TEST_SERVER,
      ipc.CHANNEL_RETRY,
      ipc.CHANNEL_OPEN_SETTINGS,
      ipc.CHANNEL_OPEN_LOCAL_SERVER,
      ipc.CHANNEL_LOCAL_SERVER,
      ipc.CHANNEL_LOCAL_SERVER_OUTPUT,
    ];
    for (const channel of channels) {
      expect(preloadSource).toContain(`"${channel}"`);
    }
  });

  it("importiert nur das Modul electron zur Laufzeit", () => {
    const runtimeImports = preloadSource
      .split(/\r?\n/)
      .filter((line) => /^import\s/.test(line) && !/^import\s+type\s/.test(line));
    expect(runtimeImports).toEqual(['import { contextBridge, ipcRenderer } from "electron";']);
  });

  it("stellt die Funktionen bereit", () => {
    for (const name of ["getConfig", "saveServerUrl", "testServer", "retry", "openSettings", "openLocalServer", "localServer", "onLocalServerOutput"]) {
      expect(preloadSource).toContain(`${name}:`);
    }
  });
});
