import { z } from "zod";
import { AgentRequestMessage, AgentResponseMessage } from "./agent.js";
import { MergeMethod, MergeOutcomeStatus, PullRequestState } from "./change-sets.js";
import { AgentLoginStatus, LoginCode, LoginFlowFields, LoginProvider } from "./logins.js";
import { JobHarness, JobUsage, NetworkPolicy, RunnerLimits } from "./harness.js";
import { AgentModel } from "./models.js";
import { AgentPermissions } from "./permissions.js";

/**
 * Drahtprotokoll zwischen `orca-host` und Server (WebSocket `/api/hosts/connect`, FR-SRV-08).
 *
 * Jede Nachricht ist ein JSON-Objekt mit dem Diskriminator `type` und wird auf beiden Seiten beim Empfang mit
 * `HostToServerMessage` bzw. `ServerToHostMessage` geparst. Neue Nachrichtentypen (z. B. für Jobs) kommen als
 * weitere Mitglieder der Unions dazu; inkompatible Änderungen erhöhen `HOST_PROTOCOL_VERSION`.
 *
 * Version 2 (Schritt 4): `assignJob`/`cancelJob` (Server → Host) und `jobStatus` (Host → Server). Version-1-Hosts
 * werden mit `incompatible_version` und der Aufforderung zum Aktualisieren abgewiesen.
 *
 * Version 3 (Schritt 5): `assignJob` trägt `limits` und `commitTrailer`; neu sind `jobOutput` (Live-Ausgabe, mit `seq`
 * je Job für die Deduplizierung nach einem Reconnect) und `jobResult` (Endergebnis mit den Repositories).
 *
 * Version 4 (Schritt 6, Runner-MCP): `agentRequest` (Host → Server, Werkzeugaufruf eines Jobs) und `agentResponse`
 * (Server → Host, Ergebnis). Der Host wiederholt unbeantwortete `agentRequest` nach jedem `welcome`; der Server
 * dedupliziert über (jobId, requestId).
 *
 * Version 5 (Schritt 7a): `assignJob` trägt `capability` (welche CLI der Host startet: `claude` oder `codex`) und
 * `permissions` (Berechtigungsmodus des Agents). Hosts unter Version 5 werden mit `incompatible_version` abgewiesen.
 *
 * Version 6 (Schritt 7b, Change Sets): Server → Host `mergeChangeSet` (PRs in Merge-Reihenfolge mergen) und
 * `refreshChangeSet` (Status der PRs abfragen); Host → Server `prStatus` und `mergeResult`. `assignJob` trägt den optionalen
 * Schalter `existingBranch` (Konfliktjob: vorhandenen Remote-Branch auschecken statt neu anlegen).
 *
 * Version 7 (Schritt 7c, Koordinator): `agentRequest` kennt die Werkzeuge `request_job` (FR-MCP-04) und `propose_plan`
 * (FR-KOOR-03). Hosts unter Version 7 kennen diese Werkzeuge nicht und werden mit `incompatible_version` abgewiesen.
 * Später dazugekommen (kompatibel, kein Versionssprung): `retry_job` und `release_job` für die Fehlerbehandlung des Koordinators; ein
 * älterer Host bietet es Claude nur nicht an.
 *
 * Version 8 (Modell pro Agent): `assignJob` trägt optional `model`; der Host startet die CLI damit. Ältere Hosts würden
 * das Feld still übergehen und mit dem Standardmodell arbeiten; deshalb werden sie abgewiesen.
 *
 * Version 9 (Anmeldungen der CLIs): Host → Server `agentLogins` (Anmeldestatus je Anbieter) und `loginFlow` (Stand eines
 * Anmeldeablaufs); Server → Host `startLogin`, `loginCode`, `cancelLogin` und `recheckLogins`. `jobResult` trägt
 * optional `loginRequired`: Die CLI wurde abgewiesen, der Job wartet auf eine neue Anmeldung statt fehlzuschlagen.
 *
 * Version 10 (Werkzeuge des Koordinators): `assignJob` trägt optional `coordinator`; der Host gibt einem Koordinator-Lauf
 * Shell, Web, Unteragents und Dateiwerkzeuge im Runner, ohne seine Änderungen zu committen. Ein älterer Host würde das
 * Feld still übergehen und den Koordinator wie bisher nur lesen lassen; deshalb werden ältere Hosts abgewiesen.
 *
 * Version 11 (Harness als Plugin-System): `assignJob` trägt `harness` (aufgelöste Plugins: Ablage/Board/Browser an oder aus, eigene
 * MCP-Server, Umgebungsvariablen, Prüfbefehl, fortzusetzende Sitzung, Kostenobergrenze, Projektgedächtnis); `jobResult` trägt
 * `usage` (Kosten und Tokens), `sessionId` und `verify` (Ergebnis des Prüfbefehls); `startRunner` trägt `limits`, und `runnerLimits`
 * ändert sie an einem laufenden Runner. Ein älterer Host würde Plugins still übergehen (z. B. eine ausgeschaltete Ablage trotzdem
 * anbieten); deshalb werden ältere Hosts abgewiesen.
 *
 * Version 12 (Netzwerk-Allowlist): `startRunner` trägt `network` (offen oder Allowlist). Der Host setzt die Allowlist mit einem
 * Egress-Proxy und einem internen Docker-Netzwerk durch. Ein älterer Host würde das Feld still übergehen und dem Runner das
 * offene Netzwerk geben, obwohl das Projekt eine Allowlist verlangt; deshalb werden ältere Hosts abgewiesen.
 */

/** Version des Drahtprotokolls. Der Server weist Hosts mit anderer Version mit klarem Hinweis ab (FR-SRV-13). */
export const HOST_PROTOCOL_VERSION = 12;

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

/** Endstatus eines Jobs, wie ihn der Host im `jobResult` meldet (FR-JOB-07). */
export const HostJobFinalStatus = z.enum(["succeeded", "failed", "cancelled"]);
export type HostJobFinalStatus = z.infer<typeof HostJobFinalStatus>;

/** Obergrenze für den Text einer `jobOutput`-Nachricht (UTF-8-Bytes, alle Chunks zusammen). */
export const JOB_OUTPUT_MAX_BYTES = 16 * 1024;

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

/** Art eines Ausgabe-Chunks: Text der CLI, Werkzeugaufruf, Statusmeldung oder Fehler (FR-JOB-06). */
export const JobOutputKind = z.enum(["text", "tool", "status", "error"]);
export type JobOutputKind = z.infer<typeof JobOutputKind>;

export const JobOutputChunk = z.object({
  kind: JobOutputKind,
  text: z.string().max(JOB_OUTPUT_MAX_BYTES),
});
export type JobOutputChunk = z.infer<typeof JobOutputChunk>;

/**
 * Live-Ausgabe eines Jobs, gebündelt (etwa alle 500 ms oder 16 KB). `seq` zählt pro Job ab 1 und steigt ohne Lücke;
 * der Server verwirft nach einem Reconnect bereits gesehene Sequenznummern (FR-SRV-09).
 */
export const JobOutputMessage = z
  .object({
    type: z.literal("jobOutput"),
    jobId: z.uuid(),
    seq: z.number().int().min(1),
    chunks: z.array(JobOutputChunk).min(1).max(256),
  })
  .refine((message) => message.chunks.reduce((sum, chunk) => sum + new TextEncoder().encode(chunk.text).byteLength, 0) <= JOB_OUTPUT_MAX_BYTES, {
    error: "Eine jobOutput-Nachricht darf höchstens 16 KB Text enthalten.",
  });
export type JobOutputMessage = z.infer<typeof JobOutputMessage>;

/**
 * Zusammenfassung der Checks eines Pull Requests: `none` (keine Checks), `pending` (mindestens einer läuft), `passing`
 * (alle erfolgreich, neutral oder übersprungen) oder `failing` (mindestens einer ist fehlgeschlagen).
 */
export const ChecksState = z.enum(["none", "pending", "passing", "failing"]);
export type ChecksState = z.infer<typeof ChecksState>;

/** Stand eines Repositories nach `prStatus` oder `mergeResult` (FR-MERGE-03/04, FR-CHAT-06). */
export const ChangeSetRepositoryReport = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  prState: PullRequestState,
  /** GitHub-Mergeability; `null`, solange GitHub sie nicht ermittelt hat. */
  mergeable: z.boolean().nullable().optional(),
  /** SHA des Merge-Commits, sobald das Repository gemergt ist. */
  mergeCommitSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  error: z.string().max(2000).optional(),
  /**
   * Zusammenfassung der Checks des PRs (`statusCheckRollup`). Fehlt das Feld (älterer Host), kennt hello-orca den Stand nicht:
   * der Server speichert dann nichts Neues und der Auto-Merge wartet nicht auf Checks, sondern behandelt es wie `none`.
   */
  checks: ChecksState.optional(),
});
export type ChangeSetRepositoryReport = z.infer<typeof ChangeSetRepositoryReport>;

/** Aktueller Stand der Pull Requests eines Change Sets (Antwort auf `refreshChangeSet`, FR-CHAT-06). */
export const PrStatusMessage = z.object({
  type: z.literal("prStatus"),
  jobId: z.uuid(),
  changeSetId: z.uuid(),
  repositories: z.array(ChangeSetRepositoryReport).max(100),
});
export type PrStatusMessage = z.infer<typeof PrStatusMessage>;

/**
 * Ergebnis eines Merge-Laufs (Antwort auf `mergeChangeSet`). hello-orca mergt nur, wenn alle PRs vorab mergebar sind; ein
 * Fehler beim Merge selbst ergibt `partially_merged`, weil GitHub Merges über mehrere Repositories nicht atomar kann.
 */
export const MergeResultMessage = z.object({
  type: z.literal("mergeResult"),
  jobId: z.uuid(),
  changeSetId: z.uuid(),
  status: MergeOutcomeStatus,
  /** Bei `failed`, `partially_merged` und `conflict` der Grund (deutsch). */
  error: z.string().max(2000).optional(),
  repositories: z.array(ChangeSetRepositoryReport).max(100),
});
export type MergeResultMessage = z.infer<typeof MergeResultMessage>;

/** Ergebnis eines Repositories im Job: Commits, Push und Pull Request bzw. Vergleichslink (FR-MERGE-01). */
export const JobResultRepository = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  branch: z.string().min(1).max(200),
  pushed: z.boolean(),
  /** Anzahl Commits des Jobs vor `origin/<default>`; 0 bedeutet: keine Änderungen, also kein PR. */
  commitCount: z.number().int().min(0),
  pullRequestUrl: z.url().max(500).optional(),
  compareUrl: z.url().max(500).optional(),
  error: z.string().max(2000).optional(),
});
export type JobResultRepository = z.infer<typeof JobResultRepository>;

/** Endergebnis eines Jobs; wird genau einmal pro Job gesendet, nach dem letzten `jobOutput`. */
export const JobResultMessage = z.object({
  type: z.literal("jobResult"),
  jobId: z.uuid(),
  status: HostJobFinalStatus,
  /** Bei `failed` der Grund (deutsch, für Menschen). */
  error: z.string().max(2000).optional(),
  /** Abschlussbericht der CLI, gekürzt. */
  summary: z.string().max(8000).optional(),
  /**
   * Die CLI hat ihr Nutzungslimit erreicht: Der Server stellt den Job wieder in die Queue, statt ihn fehlschlagen zu
   * lassen. `resetsAt` ist der Zeitpunkt, ab dem die CLI wieder Volumen hat (`null`, wenn die CLI ihn nicht nennt).
   * `status` ist dabei weiterhin `failed`, damit ältere Server den Job wie bisher als fehlgeschlagen behandeln.
   */
  usageLimit: z.object({ resetsAt: z.iso.datetime().nullable() }).optional(),
  repositories: z.array(JobResultRepository).max(100),
  /**
   * Die CLI wurde vom Anbieter abgewiesen (Login abgelaufen oder ungültig). Der Server wertet den Job dann nicht als
   * fehlgeschlagen, sondern stellt ihn zurück in die Queue, bis der Host wieder angemeldet ist.
   */
  loginRequired: z.object({ provider: LoginProvider }).optional(),
  /** Kosten und Tokens der CLI in diesem Lauf, soweit sie sie meldet. */
  usage: JobUsage.optional(),
  /** Sitzung der CLI, mit der ein Folgeauftrag oder neuer Versuch fortsetzen kann (Claude). */
  sessionId: z.string().min(1).max(200).optional(),
  /** Ergebnis des Prüfbefehls (Plugin «Prüfbefehl»): ob er grün ist und wie viele Reparaturrunden es gab. */
  verify: z.object({ ok: z.boolean(), repairRounds: z.number().int().min(0).max(3), output: z.string().max(4000) }).optional(),
});
export type JobResultMessage = z.infer<typeof JobResultMessage>;

/** Anmeldestatus aller Anbieter; nach dem `welcome` und bei jeder Änderung (FR-HOST-08). Enthält nie Zugangsdaten. */
export const AgentLoginsMessage = z.object({
  type: z.literal("agentLogins"),
  logins: z.array(AgentLoginStatus).max(10),
});
export type AgentLoginsMessage = z.infer<typeof AgentLoginsMessage>;

/** Stand eines Anmeldeablaufs, den der Server mit `startLogin` angestossen hat. */
export const LoginFlowMessage = LoginFlowFields.extend({
  type: z.literal("loginFlow"),
  flowId: z.uuid(),
  provider: LoginProvider,
});
export type LoginFlowMessage = z.infer<typeof LoginFlowMessage>;

/** Nachrichten zu einem Job, die der Host zwischenspeichert und nach einem Reconnect nachliefert. */
export type JobReportMessage = JobStatusMessage | JobOutputMessage | JobResultMessage | PrStatusMessage | MergeResultMessage;

export const HostToServerMessage = z.discriminatedUnion("type", [
  HelloMessage,
  HeartbeatMessage,
  RunnerStatusMessage,
  JobStatusMessage,
  JobOutputMessage,
  JobResultMessage,
  PrStatusMessage,
  MergeResultMessage,
  AgentRequestMessage,
  AgentLoginsMessage,
  LoginFlowMessage,
]);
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
  /** Grenzen des Containers (Plugin «Sandbox»). */
  limits: RunnerLimits.optional(),
  /** Netzwerkrichtlinie des Runners (Plugin «Netzwerk»); gilt ab dem Start des Runners. */
  network: NetworkPolicy,
});
export type StartRunnerMessage = z.infer<typeof StartRunnerMessage>;

/** Ändert die Grenzen eines laufenden Runners (`docker update`), ohne ihn neu zu starten. Leere Grenzen heben sie auf. */
export const RunnerLimitsMessage = z.object({ type: z.literal("runnerLimits"), runnerId: z.uuid(), limits: RunnerLimits });
export type RunnerLimitsMessage = z.infer<typeof RunnerLimitsMessage>;

export const StopRunnerMessage = z.object({ type: z.literal("stopRunner"), runnerId: z.uuid() });
export type StopRunnerMessage = z.infer<typeof StopRunnerMessage>;

/** Die drei Prompt-Teile eines Jobs (FR-JOB-05); der Server setzt sie aus Team, Agent und Auftrag zusammen. */
export const JobPrompt = z.object({
  team: z.string().max(30_000),
  agent: z.string().max(30_000),
  instruction: z.string().max(30_000),
});
export type JobPrompt = z.infer<typeof JobPrompt>;

/** Zeit- und Rundenlimit eines Jobs (FR-JOB-09). */
export const JobLimits = z.object({
  timeoutMs: z.number().int().min(60_000).max(24 * 60 * 60 * 1000),
  maxTurns: z.number().int().min(1).max(1000),
});
export type JobLimits = z.infer<typeof JobLimits>;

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
  limits: JobLimits,
  /** Konfliktjob (FR-MERGE-05): den bestehenden Remote-Branch `branch` auschecken statt ihn von der Basis neu anzulegen. */
  existingBranch: z.boolean().optional(),
  /** Branches erfolgreicher Vorgänger-Jobs (direkte Abhängigkeiten, nach Jobnummer); der Host führt sie in den Job-Branch zusammen. */
  baseBranches: z.array(z.string().min(1).max(200)).max(20).optional(),
  /** Benötigte Capability des Agents; bestimmt die CLI im Runner (`claude` oder `codex`). */
  capability: CapabilityName,
  /** Berechtigungen des Agents zum Zeitpunkt der Erstellung des Jobs (FR-TEAM-02, Schritt 7a). */
  permissions: AgentPermissions,
  /** Modell der CLI (`--model`); fehlt es, nimmt die CLI ihr Standardmodell. */
  model: AgentModel.optional(),
  /** Zeile, die jeder Commit des Jobs als Trailer trägt, z. B. `Orca-Job: #142` (FR-AUD-02). */
  commitTrailer: z.string().min(1).max(200),
  /**
   * Koordinator-Lauf (FR-KOOR-02): Er bekommt im Runner alle Werkzeuge (Shell, Web, Unteragents, Dateien), committet und
   * pusht aber nie; Codeänderungen gehen als Plan an die Teams. Fehlt das Feld, ist es ein gewöhnlicher Job.
   */
  coordinator: z.boolean().optional(),
  /** Aufgelöste Harness-Plugins des Projekts; fehlt das Feld, gelten die eingebauten Funktionen als eingeschaltet. */
  harness: JobHarness.optional(),
});
export type AssignJobMessage = z.infer<typeof AssignJobMessage>;

/** Der Job soll abgebrochen werden (FR-JOB-08). */
export const CancelJobMessage = z.object({ type: z.literal("cancelJob"), jobId: z.uuid(), runnerId: z.uuid() });
export type CancelJobMessage = z.infer<typeof CancelJobMessage>;

/** Ein Pull Request, den der Host in einem Change Set ansprechen soll. */
export const MergeRepositorySpec = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  prNumber: z.number().int().min(1),
  url: z.url().max(500),
  /** Position in der Merge-Reihenfolge des Projekts (FR-MERGE-04), 0 zuerst. */
  mergeOrder: z.number().int().min(0),
});
export type MergeRepositorySpec = z.infer<typeof MergeRepositorySpec>;

/**
 * Change Set in Merge-Reihenfolge mergen (FR-MERGE-03/04). Der Host prüft zuerst alle PRs (`gh pr view`), mergt nur,
 * wenn alle mergebar sind, und antwortet mit `mergeResult`. `runnerId` adressiert den Container des Jobs.
 */
export const MergeChangeSetMessage = z.object({
  type: z.literal("mergeChangeSet"),
  jobId: z.uuid(),
  changeSetId: z.uuid(),
  runnerId: z.uuid(),
  repositories: z.array(MergeRepositorySpec).min(1).max(100),
  method: MergeMethod,
});
export type MergeChangeSetMessage = z.infer<typeof MergeChangeSetMessage>;

/** Den Stand der PRs eines Change Sets abfragen (FR-CHAT-06); der Host antwortet mit `prStatus`. */
export const RefreshChangeSetMessage = z.object({
  type: z.literal("refreshChangeSet"),
  jobId: z.uuid(),
  changeSetId: z.uuid(),
  runnerId: z.uuid(),
  repositories: z.array(MergeRepositorySpec).min(1).max(100),
});
export type RefreshChangeSetMessage = z.infer<typeof RefreshChangeSetMessage>;

/** Anmeldung bei einem Anbieter starten; der Host antwortet mit `loginFlow` (Link, Gerätecode). Nur der Besitzer des Hosts. */
export const StartLoginMessage = z.object({ type: z.literal("startLogin"), flowId: z.uuid(), provider: LoginProvider });
export type StartLoginMessage = z.infer<typeof StartLoginMessage>;

/** Bestätigungscode, den die Person nach dem Anmelden im Browser eingefügt hat (Claude). Wird nicht gespeichert. */
export const LoginCodeMessage = z.object({ type: z.literal("loginCode"), flowId: z.uuid(), code: LoginCode });
export type LoginCodeMessage = z.infer<typeof LoginCodeMessage>;

export const CancelLoginMessage = z.object({ type: z.literal("cancelLogin"), flowId: z.uuid() });
export type CancelLoginMessage = z.infer<typeof CancelLoginMessage>;

/** Anmeldungen neu prüfen: Abweisungen vergessen (z. B. nach einer Anmeldung im Terminal) und den Status melden. */
export const RecheckLoginsMessage = z.object({ type: z.literal("recheckLogins") });
export type RecheckLoginsMessage = z.infer<typeof RecheckLoginsMessage>;

export const ServerToHostMessage = z.discriminatedUnion("type", [
  WelcomeMessage,
  RejectMessage,
  HeartbeatAckMessage,
  SettingsMessage,
  StartRunnerMessage,
  StopRunnerMessage,
  RunnerLimitsMessage,
  AssignJobMessage,
  CancelJobMessage,
  MergeChangeSetMessage,
  RefreshChangeSetMessage,
  AgentResponseMessage,
  StartLoginMessage,
  LoginCodeMessage,
  CancelLoginMessage,
  RecheckLoginsMessage,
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
