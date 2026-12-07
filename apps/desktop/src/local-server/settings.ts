import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

/** App-Einstellungen zum lokalen Server (Datei `local-server.json` im Benutzerprofil). */
export const LocalServerSettings = z.object({
  autostart: z.boolean(),
});
export type LocalServerSettings = z.infer<typeof LocalServerSettings>;

export const DEFAULT_SETTINGS: LocalServerSettings = { autostart: false };

export function loadSettings(file: string): LocalServerSettings {
  try {
    const json: unknown = JSON.parse(readFileSync(file, "utf8"));
    const parsed = LocalServerSettings.safeParse(json);
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(file: string, settings: LocalServerSettings): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(LocalServerSettings.parse(settings), null, 2)}\n`, "utf8");
}
