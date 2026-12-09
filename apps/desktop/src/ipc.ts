import { z } from "zod";
import { LocalServerConfig } from "./local-server/config.js";
import { SERVICE_NAMES } from "./local-server/compose-status.js";

// Kanalnamen. src/preload.ts (sandboxed, kann keine lokalen Module laden) schreibt dieselben
// Literale ab; test/preload.test.ts prüft die Gleichheit.
export const CHANNEL_GET_CONFIG = "orca:get-config";
export const CHANNEL_SAVE_SERVER_URL = "orca:save-server-url";
export const CHANNEL_TEST_SERVER = "orca:test-server";
export const CHANNEL_RETRY = "orca:retry";
export const CHANNEL_OPEN_SETTINGS = "orca:open-settings";
export const CHANNEL_OPEN_LOCAL_SERVER = "orca:open-local-server";
/** Anfragen der Seite «Lokaler Server» (eine Union aus `action`). */
export const CHANNEL_LOCAL_SERVER = "orca:local-server";
/** Fortschrittszeilen von Hauptprozess an Seite «Lokaler Server». */
export const CHANNEL_LOCAL_SERVER_OUTPUT = "orca:local-server-output";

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

/** Anfrage von der Seite «Lokaler Server». Die Einstellungen werden dabei normalisiert und geprüft. */
export const LocalServerRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("overview") }),
  z.object({ action: z.literal("check-docker") }),
  z.object({ action: z.literal("status") }),
  z.object({ action: z.literal("logs"), lines: z.number().int().min(1).max(2000) }),
  z.object({ action: z.literal("install"), config: LocalServerConfig }),
  z.object({ action: z.literal("save-config"), config: LocalServerConfig, apply: z.boolean() }),
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("stop") }),
  /** Aktualisieren aus einer neuen Image-Datei (orca-server-image-<version>.tar.gz). */
  z.object({ action: z.literal("update"), file: z.string().min(1, "Bitte zuerst die Image-Datei wählen.").max(4096) }),
  /** Öffnet im Hauptprozess den Dateidialog für die Image-Datei; Antwort `file`. */
  z.object({ action: z.literal("pick-image") }),
  /** Lädt die Image-Datei (`docker load`). */
  z.object({ action: z.literal("load-image"), file: z.string().min(1, "Bitte zuerst die Image-Datei wählen.").max(4096) }),
  z.object({ action: z.literal("uninstall"), purge: z.boolean() }),
  z.object({ action: z.literal("set-autostart"), enabled: z.boolean() }),
  z.object({ action: z.literal("connect") }),
]);
export type LocalServerRequest = z.infer<typeof LocalServerRequest>;

const ServiceInfoSchema = z.object({
  service: z.enum(SERVICE_NAMES),
  state: z.string(),
  health: z.string().nullable(),
  ok: z.boolean(),
  detail: z.string(),
});

/** Antwort des Hauptprozesses; `kind` sagt, welche Felder vorhanden sind. */
export const LocalServerResponse = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("error"), error: z.string(), hint: z.string().optional() }),
  z.object({ kind: z.literal("done"), message: z.string() }),
  z.object({ kind: z.literal("docker"), version: z.string() }),
  /** Gewählte Image-Datei (`null`: Dialog abgebrochen). */
  z.object({ kind: z.literal("file"), path: z.string().nullable() }),
  /** Image geladen; `version` ist die Version des Server-Images (1.2.3). */
  z.object({ kind: z.literal("image-loaded"), message: z.string(), version: z.string() }),
  z.object({ kind: z.literal("logs"), text: z.string() }),
  z.object({
    kind: z.literal("status"),
    installed: z.boolean(),
    phase: z.enum(["stopped", "starting", "running", "degraded"]),
    url: z.string().nullable(),
    /** Setup-Code der Ersteinrichtung im Browser (`ORCA_SETUP_TOKEN`), oder `null`. */
    setupToken: z.string().nullable(),
    services: z.array(ServiceInfoSchema),
  }),
  z.object({
    kind: z.literal("overview"),
    installed: z.boolean(),
    config: LocalServerConfig.nullable(),
    defaults: LocalServerConfig,
    url: z.string().nullable(),
    autostart: z.boolean(),
    serverDir: z.string(),
    appVersion: z.string(),
  }),
]);
export type LocalServerResponse = z.infer<typeof LocalServerResponse>;
