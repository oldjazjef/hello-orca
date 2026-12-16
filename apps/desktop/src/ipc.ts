import { z } from "zod";
import { t } from "./i18n/index.js";
import { LocalServerConfig } from "./local-server/config.js";
import { SERVICE_NAMES } from "./local-server/compose-status.js";

// Channel names. src/preload.ts (sandboxed, cannot load local modules) repeats the same
// literals; test/preload.test.ts checks that they match.
export const CHANNEL_GET_CONFIG = "orca:get-config";
export const CHANNEL_SAVE_SERVER_URL = "orca:save-server-url";
export const CHANNEL_TEST_SERVER = "orca:test-server";
export const CHANNEL_RETRY = "orca:retry";
export const CHANNEL_OPEN_SETTINGS = "orca:open-settings";
export const CHANNEL_OPEN_LOCAL_SERVER = "orca:open-local-server";
/** Requests from the "Local server" page (a union on `action`). */
export const CHANNEL_LOCAL_SERVER = "orca:local-server";
/** Progress lines from the main process to the "Local server" page. */
export const CHANNEL_LOCAL_SERVER_OUTPUT = "orca:local-server-output";
/** The messages of the active language for the renderer pages. */
export const CHANNEL_GET_MESSAGES = "orca:get-messages";

/** Payload of `saveServerUrl` and `testServer`: the raw input from the field. */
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

/** Request from the "Local server" page. The settings are normalized and validated. */
export const LocalServerRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("overview") }),
  z.object({ action: z.literal("check-docker") }),
  z.object({ action: z.literal("status") }),
  z.object({ action: z.literal("logs"), lines: z.number().int().min(1).max(2000) }),
  z.object({ action: z.literal("install"), config: LocalServerConfig }),
  z.object({ action: z.literal("save-config"), config: LocalServerConfig, apply: z.boolean() }),
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("stop") }),
  /** Update from a new image file (orca-server-image-<version>.tar.gz). */
  z.object({ action: z.literal("update"), file: z.string().min(1, { error: () => t("errors.pickImageFirst") }).max(4096) }),
  /** Opens the file dialog for the image file in the main process; answer `file`. */
  z.object({ action: z.literal("pick-image") }),
  /** Loads the image file (`docker load`). */
  z.object({ action: z.literal("load-image"), file: z.string().min(1, { error: () => t("errors.pickImageFirst") }).max(4096) }),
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

/** Answer of the main process; `kind` says which fields are present. */
export const LocalServerResponse = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("error"), error: z.string(), hint: z.string().optional() }),
  z.object({ kind: z.literal("done"), message: z.string() }),
  z.object({ kind: z.literal("docker"), version: z.string() }),
  /** Chosen image file (`null`: dialog cancelled). */
  z.object({ kind: z.literal("file"), path: z.string().nullable() }),
  /** Image loaded; `version` is the version of the server image (1.2.3). */
  z.object({ kind: z.literal("image-loaded"), message: z.string(), version: z.string() }),
  z.object({ kind: z.literal("logs"), text: z.string() }),
  z.object({
    kind: z.literal("status"),
    installed: z.boolean(),
    phase: z.enum(["stopped", "starting", "running", "degraded"]),
    url: z.string().nullable(),
    /** Setup code for the first-time setup in the browser (`ORCA_SETUP_TOKEN`), or `null`. */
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
