import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as ipc from "../src/ipc.js";

const preloadSource = readFileSync(join(__dirname, "..", "src", "preload.ts"), "utf8");

describe("preload", () => {
  it("uses the same channel names as src/ipc.ts", () => {
    const channels = [
      ipc.CHANNEL_GET_CONFIG,
      ipc.CHANNEL_GET_MESSAGES,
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

  it("only imports the electron module at runtime", () => {
    const runtimeImports = preloadSource
      .split(/\r?\n/)
      .filter((line) => /^import\s/.test(line) && !/^import\s+type\s/.test(line));
    expect(runtimeImports).toEqual(['import { contextBridge, ipcRenderer } from "electron";']);
  });

  it("provides the functions", () => {
    for (const name of ["getConfig", "getMessages", "saveServerUrl", "testServer", "retry", "openSettings", "openLocalServer", "localServer", "onLocalServerOutput"]) {
      expect(preloadSource).toContain(`${name}:`);
    }
  });
});
