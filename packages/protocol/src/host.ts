import { z } from "zod";

/**
 * Drahtprotokoll zwischen `orca-host` und Server (WebSocket `/api/hosts/connect`, FR-SRV-08).
 *
 * Jede Nachricht ist ein JSON-Objekt mit dem Diskriminator `type` und wird auf beiden Seiten beim Empfang mit
 * `HostToServerMessage` bzw. `ServerToHostMessage` geparst. Neue Nachrichtentypen (z. B. für Jobs) kommen als
 * weitere Mitglieder der Unions dazu; inkompatible Änderungen erhöhen `HOST_PROTOCOL_VERSION`.
 *
 * Version 2 (Schritt 4): `assignJob`/`cancelJob` (Server → Host) und `jobStatus` (Host → Server). Version-1-Hosts
 * werden mit `incompatible_version` und der Aufforderung zum Aktualisieren abgewiesen.
 */

/** Version des Drahtprotokolls. Der Server weist Hosts mit anderer Version mit klarem Hinweis ab (FR-SRV-13). */
export const HOST_PROTOCOL_VERSION = 2;

/** Pfad des WebSocket-Endpunkts (derselbe Origin und Port wie die API, damit der Reverse-Proxy genügt). */
export const HOST_CONNECT_PATH = "/api/hosts/connect";

/** Vorgabe für das Heartbeat-Intervall; der Server teilt den tatsächlichen Wert im `welcome` mit. */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
/** Vorgabe: ohne Heartbeat in dieser Zeit gilt ein Host als offline (FR-RUN-06). */
export const DEFAULT_HOST_OFFLINE_TIMEOUT_MS = 45_000;

/** Der Server schliesst Verbindungen, die nicht innerhalb dieser Zeit ein `hello` senden. */
export const HELLO_TIMEOUT_MS = 10_000;

/** WebSocket-Close-Codes (Anwendungsbereich 4000–4999). */
export const HostCloseCode = {
  /** Ungültiges Token, unbekannter oder widerrufener Host. */
  unauthorized: 4401,
  /** Inkompatible Protokollversion. */
  incompatibleVersion: 4426,
  /** Nachricht entspricht nicht dem Schema oder kommt zur falschen Zeit. */
  protocolViolation: 4400,
  /** Eine neuere Verbindung desselben Hosts hat diese ersetzt. */
  replaced: 4409,
  /** Der Host wurde entfernt. */
  revoked: 4403,
} as const;

/** Name einer Capability: frei definierbar (FR-HOST-03b), z. B. `claude`, `codex`, `gpu`. */
export const CapabilityName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,49}$/, { error: "Nur Kleinbuchstaben, Ziffern, Punkt, Unterstrich und Bindestrich, höchstens 50 Zeichen." });

export const HostCapability = z.object({
  name: CapabilityName,
  version: z.string().min(1).max(100).optional(),
});
export type HostCapability = z.infer<typeof HostCapability>;

export const HostResources = z.object({
  cpus: z.number().int().min(1),
  memoryMb: z.number().int().min(1),
});
export type HostResources = z.infer<typeof HostResources>;

export const RunnerState = z.enum(["starting", "running", "stopped", "failed"]);
export type RunnerState = z.infer<typeof RunnerState>;

/** Zustand eines Runner-Containers, wie ihn der Host sieht. */
export const RunnerReport = z.object({
  runnerId: z.uuid(),
  state: RunnerState,
  error: z.string().max(2000).optional(),
});
export type RunnerReport = z.infer<typeof RunnerReport>;

/** Status eines Jobs (FR-JOB-07). */
export const JobStatus = z.enum(["queued", "assigned", "running", "waiting_for_input", "succeeded", "failed", "cancelled"]);
export type JobStatus = z.infer<typeof JobStatus>;

/** Status, die ein Host melden darf; `queued` und `assigned` setzt allein der Server. */
export const HostJobStatus = z.enum(["running", "waiting_for_input", "succeeded", "failed", "cancelled"]);
export type HostJobStatus = z.infer<typeof HostJobStatus>;

export const RepositorySpec = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  url: z.string().min(1).max(500),
  defaultBranch: z.string().min(1).max(200),
});
export type RepositorySpec = z.infer<typeof RepositorySpec>;

// ---------------------------------------------------------------- Host → Server

/** Erste Nachricht nach dem Verbindungsaufbau; enthält die Authentifizierung per Host-Token. */
export const HelloMessage = z.object({
  type: z.literal("hello"),
  protocolVersion: z.number().int(),
  hostId: z.uuid(),
  token: z.string().min(1).max(500),
  /** Version der `orca-host`-Software. */
  version: z.string().min(1).max(100),
  capabilities: z.array(HostCapability).max(100),
  resources: HostResources,
  /** Runner-Container, die auf dem Host gerade existieren (für den Abgleich nach einem Reconnect). */
  runners: z.array(RunnerReport).max(1000),
});
export type HelloMessage = z.infer<typeof HelloMessage>;

/**
 * Nur `type` und `protocolVersion` von `hello`: Damit lässt sich die Version prüfen, bevor die übrigen Felder
 * (die sich zwischen Versionen ändern können) geparst werden.
 */
export const HelloEnvelope = z.object({ type: z.literal("hello"), protocolVersion: z.number().int() });
export type HelloEnvelope = z.infer<typeof HelloEnvelope>;

export const HeartbeatMessage = z.object({
  type: z.literal("heartbeat"),
  /** Aktueller Stand der Runner; `running` aktualisiert deren Heartbeat (FR-RUN-06). */
  runners: z.array(RunnerReport).max(1000).default([]),
});
export type HeartbeatMessage = z.infer<typeof HeartbeatMessage>;

export const RunnerStatusMessage = RunnerReport.extend({ type: z.literal("runnerStatus") });
export type RunnerStatusMessage = z.infer<typeof RunnerStatusMessage>;

/** Fortschritt eines Jobs auf dem Host (FR-JOB-07). Der Server ignoriert Meldungen zu Jobs, die nicht auf diesem Host liegen. */
export const JobStatusMessage = z.object({
  type: z.literal("jobStatus"),
  jobId: z.uuid(),
  status: HostJobStatus,
  /** Bei `failed` der Grund (deutsch, für Menschen). */
  error: z.string().max(2000).optional(),
});
export type JobStatusMessage = z.infer<typeof JobStatusMessage>;

export const HostToServerMessage = z.discriminatedUnion("type", [HelloMessage, HeartbeatMessage, RunnerStatusMessage, JobStatusMessage]);
export type HostToServerMessage = z.infer<typeof HostToServerMessage>;

// ---------------------------------------------------------------- Server → Host

/** Einstellungen des Besitzers, die der Host lokal durchsetzt (FR-HOST-05/06). */
export const HostSettings = z.object({
  maxRunners: z.number().int().min(1),
  paused: z.boolean(),
});
export type HostSettings = z.infer<typeof HostSettings>;

export const WelcomeMessage = z.object({
  type: z.literal("welcome"),
  protocolVersion: z.number().int(),
  heartbeatIntervalMs: z.number().int().min(100),
  settings: HostSettings,
});
export type WelcomeMessage = z.infer<typeof WelcomeMessage>;

export const RejectReasonCode = z.enum(["unauthorized", "revoked", "incompatible_version", "protocol_violation"]);
export type RejectReasonCode = z.infer<typeof RejectReasonCode>;

/** Die Verbindung wird danach vom Server geschlossen. `reason` ist für Menschen bestimmt (deutsch). */
export const RejectMessage = z.object({
  type: z.literal("reject"),
  code: RejectReasonCode,
  reason: z.string(),
  /** Bei `incompatible_version`: die Version, die der Server spricht. */
  serverProtocolVersion: z.number().int().optional(),
});
export type RejectMessage = z.infer<typeof RejectMessage>;

export const HeartbeatAckMessage = z.object({ type: z.literal("heartbeatAck") });
export type HeartbeatAckMessage = z.infer<typeof HeartbeatAckMessage>;

/** Geänderte Einstellungen (Pausieren, Limit), ohne dass der Host neu verbinden muss. */
export const SettingsMessage = HostSettings.extend({ type: z.literal("settings") });
export type SettingsMessage = z.infer<typeof SettingsMessage>;

export const StartRunnerMessage = z.object({
  type: z.literal("startRunner"),
  runnerId: z.uuid(),
  projectId: z.uuid(),
  repositories: z.array(RepositorySpec).max(100),
});
export type StartRunnerMessage = z.infer<typeof StartRunnerMessage>;

export const StopRunnerMessage = z.object({ type: z.literal("stopRunner"), runnerId: z.uuid() });
export type StopRunnerMessage = z.infer<typeof StopRunnerMessage>;

/** Die drei Prompt-Teile eines Jobs (FR-JOB-05); der Server setzt sie aus Team, Agent und Auftrag zusammen. */
export const JobPrompt = z.object({
  team: z.string().max(30_000),
  agent: z.string().max(30_000),
  instruction: z.string().max(30_000),
});
export type JobPrompt = z.infer<typeof JobPrompt>;

/** Der Server hat den Job diesem Runner zugewiesen (FR-JOB-03). Wird nach einem Reconnect erneut gesendet, bis der Host `running` meldet. */
export const AssignJobMessage = z.object({
  type: z.literal("assignJob"),
  jobId: z.uuid(),
  jobNumber: z.number().int().min(1),
  projectId: z.uuid(),
  runnerId: z.uuid(),
  /** Einheitlicher Branch-Name in allen betroffenen Repositories, `orca/job-<nummer>` (FR-JOB-05). */
  branch: z.string().min(1).max(200),
  repositories: z.array(RepositorySpec).max(100),
  prompt: JobPrompt,
});
export type AssignJobMessage = z.infer<typeof AssignJobMessage>;

/** Der Job soll abgebrochen werden (FR-JOB-08). */
export const CancelJobMessage = z.object({ type: z.literal("cancelJob"), jobId: z.uuid(), runnerId: z.uuid() });
export type CancelJobMessage = z.infer<typeof CancelJobMessage>;

export const ServerToHostMessage = z.discriminatedUnion("type", [
  WelcomeMessage,
  RejectMessage,
  HeartbeatAckMessage,
  SettingsMessage,
  StartRunnerMessage,
  StopRunnerMessage,
  AssignJobMessage,
  CancelJobMessage,
]);
export type ServerToHostMessage = z.infer<typeof ServerToHostMessage>;

/** Parst eine rohe WebSocket-Nachricht (JSON-Text) mit dem Schema; `undefined`, wenn sie ungültig ist. */
export function parseWireMessage<S extends z.ZodType>(schema: S, raw: string): z.output<S> | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const result = schema.safeParse(json);
  return result.success ? result.data : undefined;
}
