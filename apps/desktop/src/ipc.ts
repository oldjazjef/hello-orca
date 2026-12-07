import { z } from "zod";

// Kanalnamen. src/preload.ts (sandboxed, kann keine lokalen Module laden) schreibt dieselben
// Literale ab; test/preload.test.ts prüft die Gleichheit.
export const CHANNEL_GET_CONFIG = "orca:get-config";
export const CHANNEL_SAVE_SERVER_URL = "orca:save-server-url";
export const CHANNEL_TEST_SERVER = "orca:test-server";
export const CHANNEL_RETRY = "orca:retry";
export const CHANNEL_OPEN_SETTINGS = "orca:open-settings";

/** Payload von `saveServerUrl` und `testServer`: die rohe Eingabe aus dem Feld. */
export const ServerUrlPayload = z.string().max(2048);

export const ConfigResult = z.object({
  serverUrl: z.string().nullable(),
  defaultUrl: z.string(),
});
export type ConfigResult = z.infer<typeof ConfigResult>;

export const SaveServerUrlResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type SaveServerUrlResult = z.infer<typeof SaveServerUrlResult>;

export const TestServerResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), version: z.string().optional() }),
  z.object({ ok: z.literal(false), error: z.string() }),
]);
export type TestServerResult = z.infer<typeof TestServerResult>;
