import { t } from "../i18n/index.js";
import type { LocalServerRequest, LocalServerResponse } from "../ipc.js";
import type { ActionResult, LocalServerManager } from "./manager.js";
import { loadSettings, saveSettings } from "./settings.js";

export interface HandlerContext {
  manager: LocalServerManager;
  settingsFile: string;
  appVersion: string;
  /** Opens the file dialog for the image file (main process); `null` if cancelled. */
  pickImageFile: () => Promise<string | null>;
  /** Asks for confirmation before the data is deleted (dialog in the main process). */
  confirmPurge: () => Promise<boolean>;
  /** Sets the server address of the app and loads it. */
  connect: (url: string) => { ok: true } | { ok: false; error: string };
}

function fromAction(result: ActionResult): LocalServerResponse {
  if (result.ok) {
    return { kind: "done", message: result.message };
  }
  return result.hint === undefined
    ? { kind: "error", error: result.error }
    : { kind: "error", error: result.error, hint: result.hint };
}

/** Executes a validated request from the "Local server" page. */
export async function handleLocalServerRequest(request: LocalServerRequest, ctx: HandlerContext): Promise<LocalServerResponse> {
  const { manager } = ctx;
  switch (request.action) {
    case "overview":
      return {
        kind: "overview",
        installed: manager.isInstalled(),
        config: manager.readConfig(),
        defaults: manager.defaults(),
        url: manager.publicUrl(),
        autostart: loadSettings(ctx.settingsFile).autostart,
        serverDir: manager.serverDir,
        appVersion: ctx.appVersion,
      };
    case "check-docker": {
      const check = await manager.checkDocker();
      return check.ok ? { kind: "docker", version: check.version } : { kind: "error", error: check.error };
    }
    case "status": {
      const status = await manager.status();
      if (!status.ok) {
        return { kind: "error", error: status.error };
      }
      const { installed, phase, url, services, setupToken } = status.status;
      // The page shows "not installed" via `installed`; the phase is then `stopped`.
      return { kind: "status", installed, phase, url, services, setupToken };
    }
    case "logs": {
      const logs = await manager.logs(request.lines);
      return logs.ok ? { kind: "logs", text: logs.text } : { kind: "error", error: logs.error };
    }
    case "install":
      return fromAction(await manager.install(request.config));
    case "save-config":
      return fromAction(await manager.saveConfig(request.config, request.apply));
    case "start":
      return fromAction(await manager.start());
    case "stop":
      return fromAction(await manager.stop());
    case "update":
      return fromAction(await manager.update(request.file));
    case "pick-image":
      return { kind: "file", path: await ctx.pickImageFile() };
    case "load-image": {
      const loaded = await manager.loadImage(request.file);
      return loaded.ok ? { kind: "image-loaded", message: loaded.message, version: loaded.version } : { kind: "error", error: loaded.error };
    }
    case "uninstall": {
      if (request.purge && !(await ctx.confirmPurge())) {
        return { kind: "error", error: t("handler.purgeCancelled") };
      }
      return fromAction(await manager.uninstall(request.purge));
    }
    case "set-autostart":
      saveSettings(ctx.settingsFile, { autostart: request.enabled });
      return { kind: "done", message: request.enabled ? t("handler.autostartOn") : t("handler.autostartOff") };
    case "connect": {
      const url = manager.publicUrl();
      if (url === null) {
        return { kind: "error", error: t("handler.notSetUp") };
      }
      const result = ctx.connect(url);
      return result.ok ? { kind: "done", message: t("handler.connecting", { url }) } : { kind: "error", error: result.error };
    }
  }
}
