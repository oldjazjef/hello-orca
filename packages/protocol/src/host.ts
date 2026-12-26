import { z } from "zod";
import { AgentRequestMessage, AgentResponseMessage } from "./agent.js";
import { MergeMethod, MergeOutcomeStatus, PullRequestState } from "./change-sets.js";
import { AgentLoginStatus, LoginCode, LoginFlowFields, LoginProvider } from "./logins.js";
import { JobHarness, JobUsage, NetworkPolicy, RunnerLimits, VERIFY_MAX_REPAIR_ROUNDS } from "./harness.js";
import { AgentEffort, AgentModel } from "./models.js";
import { JobProvider } from "./providers.js";
import { AgentPermissions } from "./permissions.js";
import { KnowledgeBriefing } from "./knowledge.js";
import { CancelConnectorRunMessage, ConnectorRunStatusMessage, RunConnectorMessage } from "./knowledge-connector-wire.js";
import { REFERENCES_MAX, ReferenceSummary } from "./references.js";

/**
 * Wire protocol between `orca-host` and the server (WebSocket `/api/hosts/connect`, FR-SRV-08).
 *
 * Every message is a JSON object with the discriminator `type` and is parsed on both sides on receipt with
 * `HostToServerMessage` or `ServerToHostMessage`. New message types (e.g. for jobs) are added as
 * further members of the unions; incompatible changes raise `HOST_PROTOCOL_VERSION`.
 *
 * Version 2 (step 4): `assignJob`/`cancelJob` (server → host) and `jobStatus` (host → server). Version 1 hosts
 * are rejected with `incompatible_version` and a request to update.
 *
 * Version 3 (step 5): `assignJob` carries `limits` and `commitTrailer`; new are `jobOutput` (live output, with `seq`
 * per job for deduplication after a reconnect) and `jobResult` (final result with the repositories).
 *
 * Version 4 (step 6, runner MCP): `agentRequest` (host → server, tool call of a job) and `agentResponse`
 * (server → host, result). The host repeats unanswered `agentRequest`s after every `welcome`; the server
 * deduplicates by (jobId, requestId).
 *
 * Version 5 (step 7a): `assignJob` carries `capability` (which CLI the host starts: `claude` or `codex`) and
 * `permissions` (permission mode of the agent). Hosts below version 5 are rejected with `incompatible_version`.
 *
 * Version 6 (step 7b, change sets): server → host `mergeChangeSet` (merge PRs in merge order) and
 * `refreshChangeSet` (query the status of the PRs); host → server `prStatus` and `mergeResult`. `assignJob` carries the optional
 * switch `existingBranch` (conflict job: check out the existing remote branch instead of creating a new one).
 *
 * Version 7 (step 7c, coordinator): `agentRequest` knows the tools `request_job` (FR-MCP-04) and `propose_plan`
 * (FR-KOOR-03). Hosts below version 7 do not know these tools and are rejected with `incompatible_version`.
 * Added later (compatible, no version bump): `retry_job` and `release_job` for the coordinator's error handling; an
 * older host just does not offer them to Claude.
 *
 * Version 8 (model per agent): `assignJob` optionally carries `model`; the host starts the CLI with it. Older hosts would
 * silently ignore the field and work with the default model; they are therefore rejected.
 *
 * Version 9 (CLI sign-ins): host → server `agentLogins` (sign-in status per provider) and `loginFlow` (state of a
 * sign-in flow); server → host `startLogin`, `loginCode`, `cancelLogin` and `recheckLogins`. `jobResult` optionally carries
 * `loginRequired`: the CLI was rejected, the job waits for a new sign-in instead of failing.
 *
 * Version 10 (coordinator tools): `assignJob` optionally carries `coordinator`; the host gives a coordinator run
 * shell, web, subagents and file tools in the runner without committing its changes. An older host would silently ignore the
 * field and let the coordinator only read as before; older hosts are therefore rejected.
 *
 * Version 11 (harness as a plugin system): `assignJob` carries `harness` (resolved plugins: Files/board/browser on or off, custom
 * MCP servers, environment variables, verify command, session to resume, cost limit, project memory); `jobResult` carries
 * `usage` (costs and tokens), `sessionId` and `verify` (result of the verify command); `startRunner` carries `limits`, and `runnerLimits`
 * changes them on a running runner. An older host would silently ignore plugins (e.g. still offer a disabled Files); older
 * hosts are therefore rejected.
 *
 * Version 12 (network allowlist): `startRunner` carries `network` (open or allowlist). The host enforces the allowlist with an
 * egress proxy and an internal Docker network. An older host would silently ignore the field and give the runner the
 * open network even though the project requires an allowlist; older hosts are therefore rejected.
 *
 * Version 13 (model providers): `assignJob` carries `provider` (API key or compatible endpoint). An older host would ignore
 * it and run the job on its own login with a different model provider than configured; older hosts are therefore rejected.
 *
 * Version 14 (verify loop): `harness.verify.command` may be `null` (the host detects the checks from the repository) and allows
 * up to 5 repair rounds; `jobResult.verify` carries the effective `command`. An older host would reject `null` and fail the
 * job; older hosts are therefore rejected.
 *
 * Added later (compatible, no version bump): `assignJob.knowledge` (knowledge briefing: proactivity and the project's approved
 * rules for the job prompt) and the agent tools `knowledge_*` (the host forwards unknown server tools as `agentRequest`
 * unchanged). An older host ignores the briefing and does not offer the tools to Claude.
 *
 * Added later (compatible, no version bump): connector runs for the knowledge base (stage 3). Server → host `runConnector` and
 * `cancelConnectorRun`; host → server `connectorRunStatus`; documents and results travel over HTTP (`/api/host/connector-runs/…`),
 * never over the socket. A host announces that it can run connectors with the capability `connectors`; the server does not send
 * `runConnector` to a host without it and tells the user that the host is too old instead. An older host that receives the message anyway
 * would drop it as invalid, so the server never does that.
 *
 * Version 15 (token usage): `assignJob` carries `effort`, `prompt.status` and `prompt.handover` (the coordinator's project
 * state is no longer part of `prompt.team`), and `harness` carries `resumeSameRole` and `economy`; `jobResult.usage` carries
 * `cacheWriteTokens` and `contextTokens`. An older host would ignore them and drop the project state and the handover; older
 * hosts are therefore rejected.
 */

/** Version of the wire protocol. The server rejects hosts with a different version with a clear message (FR-SRV-13). */
export const HOST_PROTOCOL_VERSION = 15;

/** Path of the WebSocket endpoint (same origin and port as the API so that the reverse proxy suffices). */
export const HOST_CONNECT_PATH = "/api/hosts/connect";

/** Default for the heartbeat interval; the server announces the actual value in `welcome`. */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
/** Default: without a heartbeat in this time a host counts as offline (FR-RUN-06). */
export const DEFAULT_HOST_OFFLINE_TIMEOUT_MS = 45_000;
/** Default: a host that stays silent this long loses its runners and running jobs (FR-RUN-06). Shorter outages leave them alone. */
export const DEFAULT_HOST_RELEASE_TIMEOUT_MS = 600_000;

/** The server closes connections that do not send a `hello` within this time. */
export const HELLO_TIMEOUT_MS = 10_000;

/** WebSocket-Close-Codes (Anwendungsbereich 4000–4999). */
export const HostCloseCode = {
  /** Invalid token, unknown or revoked host. */
  unauthorized: 4401,
  /** Incompatible protocol version. */
  incompatibleVersion: 4426,
  /** Message does not match the schema or arrives at the wrong time. */
  protocolViolation: 4400,
  /** A newer connection of the same host has replaced this one. */
  replaced: 4409,
  /** The host was removed. */
  revoked: 4403,
} as const;

/** Name of a capability: freely definable (FR-HOST-03b), e.g. `claude`, `codex`, `gpu`. */
export const CapabilityName = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,49}$/, { error: "Lowercase letters, digits, dot, underscore and hyphen only, at most 50 characters." });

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

/** State of a runner container as the host sees it. */
export const RunnerReport = z.object({
  runnerId: z.uuid(),
  state: RunnerState,
  error: z.string().max(2000).optional(),
});
export type RunnerReport = z.infer<typeof RunnerReport>;

/** Status eines Jobs (FR-JOB-07). */
export const JobStatus = z.enum(["queued", "assigned", "running", "waiting_for_input", "succeeded", "failed", "cancelled"]);
export type JobStatus = z.infer<typeof JobStatus>;

/** Statuses a host may report; `queued` and `assigned` are set by the server alone. */
export const HostJobStatus = z.enum(["running", "waiting_for_input", "succeeded", "failed", "cancelled"]);
export type HostJobStatus = z.infer<typeof HostJobStatus>;

/** Final status of a job as the host reports it in `jobResult` (FR-JOB-07). */
export const HostJobFinalStatus = z.enum(["succeeded", "failed", "cancelled"]);
export type HostJobFinalStatus = z.infer<typeof HostJobFinalStatus>;

/** Upper limit for the text of a `jobOutput` message (UTF-8 bytes, all chunks together). */
export const JOB_OUTPUT_MAX_BYTES = 16 * 1024;

export const RepositorySpec = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  url: z.string().min(1).max(500),
  defaultBranch: z.string().min(1).max(200),
});
export type RepositorySpec = z.infer<typeof RepositorySpec>;

// ---------------------------------------------------------------- Host → Server

/** First message after the connection is established; contains the authentication via host token. */
export const HelloMessage = z.object({
  type: z.literal("hello"),
  protocolVersion: z.number().int(),
  hostId: z.uuid(),
  token: z.string().min(1).max(500),
  /** Version of the `orca-host` software. */
  version: z.string().min(1).max(100),
  capabilities: z.array(HostCapability).max(100),
  resources: HostResources,
  /** Runner containers that currently exist on the host (for reconciliation after a reconnect). */
  runners: z.array(RunnerReport).max(1000),
});
export type HelloMessage = z.infer<typeof HelloMessage>;

/**
 * Only `type` and `protocolVersion` of `hello`: this lets the version be checked before the remaining fields
 * (which can change between versions) are parsed.
 */
export const HelloEnvelope = z.object({ type: z.literal("hello"), protocolVersion: z.number().int() });
export type HelloEnvelope = z.infer<typeof HelloEnvelope>;

export const HeartbeatMessage = z.object({
  type: z.literal("heartbeat"),
  /** Current state of the runners; `running` refreshes their heartbeat (FR-RUN-06). */
  runners: z.array(RunnerReport).max(1000).default([]),
});
export type HeartbeatMessage = z.infer<typeof HeartbeatMessage>;

export const RunnerStatusMessage = RunnerReport.extend({ type: z.literal("runnerStatus") });
export type RunnerStatusMessage = z.infer<typeof RunnerStatusMessage>;

/** Progress of a job on the host (FR-JOB-07). The server ignores reports about jobs that are not on this host. */
export const JobStatusMessage = z.object({
  type: z.literal("jobStatus"),
  jobId: z.uuid(),
  status: HostJobStatus,
  /** On `failed` the reason (English, for humans). */
  error: z.string().max(2000).optional(),
});
export type JobStatusMessage = z.infer<typeof JobStatusMessage>;

/** Kind of an output chunk: CLI text, tool call, status message or error (FR-JOB-06). */
export const JobOutputKind = z.enum(["text", "tool", "status", "error"]);
export type JobOutputKind = z.infer<typeof JobOutputKind>;

export const JobOutputChunk = z.object({
  kind: JobOutputKind,
  text: z.string().max(JOB_OUTPUT_MAX_BYTES),
});
export type JobOutputChunk = z.infer<typeof JobOutputChunk>;

/**
 * Live output of a job, bundled (roughly every 500 ms or 16 KB). `seq` counts per job from 1 and rises without gaps;
 * after a reconnect the server discards sequence numbers it has already seen (FR-SRV-09).
 */
export const JobOutputMessage = z
  .object({
    type: z.literal("jobOutput"),
    jobId: z.uuid(),
    seq: z.number().int().min(1),
    chunks: z.array(JobOutputChunk).min(1).max(256),
  })
  .refine((message) => message.chunks.reduce((sum, chunk) => sum + new TextEncoder().encode(chunk.text).byteLength, 0) <= JOB_OUTPUT_MAX_BYTES, {
    error: "A jobOutput message may contain at most 16 KB of text.",
  });
export type JobOutputMessage = z.infer<typeof JobOutputMessage>;

/**
 * Summary of a pull request's checks: `none` (no checks), `pending` (at least one is running), `passing`
 * (all successful, neutral or skipped) or `failing` (at least one failed).
 */
export const ChecksState = z.enum(["none", "pending", "passing", "failing"]);
export type ChecksState = z.infer<typeof ChecksState>;

/** State of a repository after `prStatus` or `mergeResult` (FR-MERGE-03/04, FR-CHAT-06). */
export const ChangeSetRepositoryReport = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  prState: PullRequestState,
  /** GitHub mergeability; `null` as long as GitHub has not determined it. */
  mergeable: z.boolean().nullable().optional(),
  /** SHA of the merge commit once the repository is merged. */
  mergeCommitSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  error: z.string().max(2000).optional(),
  /**
   * Summary of the PR's checks (`statusCheckRollup`). If the field is missing (older host), hello-orca does not know the state:
   * the server then stores nothing new and auto-merge does not wait for checks but treats it like `none`.
   */
  checks: ChecksState.optional(),
});
export type ChangeSetRepositoryReport = z.infer<typeof ChangeSetRepositoryReport>;

/** Current state of a change set's pull requests (response to `refreshChangeSet`, FR-CHAT-06). */
export const PrStatusMessage = z.object({
  type: z.literal("prStatus"),
  jobId: z.uuid(),
  changeSetId: z.uuid(),
  repositories: z.array(ChangeSetRepositoryReport).max(100),
});
export type PrStatusMessage = z.infer<typeof PrStatusMessage>;

/**
 * Result of a merge run (response to `mergeChangeSet`). hello-orca only merges if all PRs are mergeable beforehand; an
 * error in the merge itself yields `partially_merged` because GitHub cannot do merges across several repositories atomically.
 */
export const MergeResultMessage = z.object({
  type: z.literal("mergeResult"),
  jobId: z.uuid(),
  changeSetId: z.uuid(),
  status: MergeOutcomeStatus,
  /** On `failed`, `partially_merged` and `conflict` the reason (English). */
  error: z.string().max(2000).optional(),
  repositories: z.array(ChangeSetRepositoryReport).max(100),
});
export type MergeResultMessage = z.infer<typeof MergeResultMessage>;

/** Result of a repository in the job: commits, push and pull request or comparison link (FR-MERGE-01). */
export const JobResultRepository = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  branch: z.string().min(1).max(200),
  pushed: z.boolean(),
  /** Number of the job's commits ahead of `origin/<default>`; 0 means: no changes, so no PR. */
  commitCount: z.number().int().min(0),
  pullRequestUrl: z.url().max(500).optional(),
  compareUrl: z.url().max(500).optional(),
  error: z.string().max(2000).optional(),
});
export type JobResultRepository = z.infer<typeof JobResultRepository>;

/** Final result of a job; sent exactly once per job, after the last `jobOutput`. */
export const JobResultMessage = z.object({
  type: z.literal("jobResult"),
  jobId: z.uuid(),
  status: HostJobFinalStatus,
  /** On `failed` the reason (English, for humans). */
  error: z.string().max(2000).optional(),
  /** Final report of the CLI, shortened. */
  summary: z.string().max(8000).optional(),
  /**
   * The CLI has reached its usage limit: the server puts the job back in the queue instead of letting it fail.
   * `resetsAt` is the time from which the CLI has capacity again (`null` if the CLI does not state it).
   * `status` is still `failed` so that older servers treat the job as failed as before.
   */
  usageLimit: z.object({ resetsAt: z.iso.datetime().nullable() }).optional(),
  repositories: z.array(JobResultRepository).max(100),
  /**
   * The CLI was rejected by the provider (sign-in expired or invalid). The server then does not count the job as
   * failed but puts it back in the queue until the host is signed in again.
   */
  loginRequired: z.object({ provider: LoginProvider }).optional(),
  /** Costs and tokens of the CLI in this run, as far as it reports them. */
  usage: JobUsage.optional(),
  /** Session of the CLI with which a follow-up task or new attempt can continue (Claude). */
  sessionId: z.string().min(1).max(200).optional(),
  /**
   * Result of the verify loop ("Verify loop" plugin): whether it is green, how many repair rounds there were and which
   * command ran (detected or configured). Missing if nothing was checked (no changes, nothing detected).
   */
  verify: z
    .object({
      ok: z.boolean(),
      repairRounds: z.number().int().min(0).max(VERIFY_MAX_REPAIR_ROUNDS),
      output: z.string().max(4000),
      command: z.string().max(2000).optional(),
    })
    .optional(),
});
export type JobResultMessage = z.infer<typeof JobResultMessage>;

/** Sign-in status of all providers; after `welcome` and on every change (FR-HOST-08). Never contains credentials. */
export const AgentLoginsMessage = z.object({
  type: z.literal("agentLogins"),
  logins: z.array(AgentLoginStatus).max(10),
});
export type AgentLoginsMessage = z.infer<typeof AgentLoginsMessage>;

/** State of a sign-in flow that the server started with `startLogin`. */
export const LoginFlowMessage = LoginFlowFields.extend({
  type: z.literal("loginFlow"),
  flowId: z.uuid(),
  provider: LoginProvider,
});
export type LoginFlowMessage = z.infer<typeof LoginFlowMessage>;

/** Messages about a job that the host buffers and redelivers after a reconnect. */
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
  ConnectorRunStatusMessage,
]);
export type HostToServerMessage = z.infer<typeof HostToServerMessage>;

// ---------------------------------------------------------------- Server → Host

/** Settings of the owner that the host enforces locally (FR-HOST-05/06). */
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

/** The server closes the connection afterwards. `reason` is meant for humans (English). */
export const RejectMessage = z.object({
  type: z.literal("reject"),
  code: RejectReasonCode,
  reason: z.string(),
  /** On `incompatible_version`: the version the server speaks. */
  serverProtocolVersion: z.number().int().optional(),
});
export type RejectMessage = z.infer<typeof RejectMessage>;

export const HeartbeatAckMessage = z.object({ type: z.literal("heartbeatAck") });
export type HeartbeatAckMessage = z.infer<typeof HeartbeatAckMessage>;

/** Changed settings (pausing, limit) without the host having to reconnect. */
export const SettingsMessage = HostSettings.extend({ type: z.literal("settings") });
export type SettingsMessage = z.infer<typeof SettingsMessage>;

export const StartRunnerMessage = z.object({
  type: z.literal("startRunner"),
  runnerId: z.uuid(),
  projectId: z.uuid(),
  repositories: z.array(RepositorySpec).max(100),
  /** Limits of the container ("Sandbox" plugin). */
  limits: RunnerLimits.optional(),
  /** Network policy of the runner ("Network" plugin); applies from the start of the runner. */
  network: NetworkPolicy,
});
export type StartRunnerMessage = z.infer<typeof StartRunnerMessage>;

/** Changes the limits of a running runner (`docker update`) without restarting it. Empty limits remove them. */
export const RunnerLimitsMessage = z.object({ type: z.literal("runnerLimits"), runnerId: z.uuid(), limits: RunnerLimits });
export type RunnerLimitsMessage = z.infer<typeof RunnerLimitsMessage>;

export const StopRunnerMessage = z.object({ type: z.literal("stopRunner"), runnerId: z.uuid() });
export type StopRunnerMessage = z.infer<typeof StopRunnerMessage>;

/** Maximum length of each text of a job's prompt. */
export const JOB_PROMPT_TEXT_MAX = 30_000;

/** The three prompt parts of a job (FR-JOB-05); the server assembles them from team, agent and task. */
export const JobPrompt = z.object({
  team: z.string().max(JOB_PROMPT_TEXT_MAX),
  agent: z.string().max(JOB_PROMPT_TEXT_MAX),
  instruction: z.string().max(JOB_PROMPT_TEXT_MAX),
  /** Coordinator runs: the current project state (jobs, pull requests, change sets, plans). */
  status: z.string().max(JOB_PROMPT_TEXT_MAX).optional(),
  /** Jobs that continue another one: how the earlier run ended. */
  handover: z.string().max(JOB_PROMPT_TEXT_MAX).optional(),
});
export type JobPrompt = z.infer<typeof JobPrompt>;

/** Time and round limit of a job (FR-JOB-09). */
export const JobLimits = z.object({
  timeoutMs: z.number().int().min(60_000).max(24 * 60 * 60 * 1000),
  maxTurns: z.number().int().min(1).max(1000),
});
export type JobLimits = z.infer<typeof JobLimits>;

/** The server has assigned the job to this runner (FR-JOB-03). Resent after a reconnect until the host reports `running`. */
export const AssignJobMessage = z.object({
  type: z.literal("assignJob"),
  jobId: z.uuid(),
  jobNumber: z.number().int().min(1),
  projectId: z.uuid(),
  runnerId: z.uuid(),
  /** Uniform branch name in all affected repositories, `orca/job-<number>` (FR-JOB-05). */
  branch: z.string().min(1).max(200),
  repositories: z.array(RepositorySpec).max(100),
  prompt: JobPrompt,
  limits: JobLimits,
  /** Conflict job (FR-MERGE-05): check out the existing remote branch `branch` instead of creating it anew from the base. */
  existingBranch: z.boolean().optional(),
  /** Branches of successful predecessor jobs (direct dependencies, by job number); the host merges them into the job branch. */
  baseBranches: z.array(z.string().min(1).max(200)).max(20).optional(),
  /** Required capability of the agent; determines the CLI in the runner (`claude` or `codex`). */
  capability: CapabilityName,
  /** Permissions of the agent at the time the job was created (FR-TEAM-02, step 7a). */
  permissions: AgentPermissions,
  /** Model of the CLI (`--model`); if absent, the CLI uses its default model. */
  model: AgentModel.optional(),
  /** Reasoning effort of the CLI; if absent, the CLI uses its default. */
  effort: AgentEffort.optional(),
  /** Model provider (API key or compatible endpoint) instead of the CLI's login on the host; absent = login. */
  provider: JobProvider.optional(),
  /** Line that every commit of the job carries as a trailer, e.g. `Orca-Job: #142` (FR-AUD-02). */
  commitTrailer: z.string().min(1).max(200),
  /**
   * Coordinator run (FR-KOOR-02): it gets all tools in the runner (shell, web, subagents, files), but never commits or
   * pushes; code changes go to the teams as a plan. If the field is missing, it is an ordinary job.
   */
  coordinator: z.boolean().optional(),
  /** Resolved harness plugins of the project; if the field is missing, the built-in functions count as enabled. */
  harness: JobHarness.optional(),
  /** References of the project (character sheets, styles) that agents should follow for images; absent = none or older server. */
  references: z.array(ReferenceSummary).max(REFERENCES_MAX).optional(),
  /** Knowledge briefing (proactivity and approved rules of the project); absent = off or older server. Added compatibly, no version bump. */
  knowledge: KnowledgeBriefing.optional(),
});
export type AssignJobMessage = z.infer<typeof AssignJobMessage>;

/** The job is to be cancelled (FR-JOB-08). */
export const CancelJobMessage = z.object({ type: z.literal("cancelJob"), jobId: z.uuid(), runnerId: z.uuid() });
export type CancelJobMessage = z.infer<typeof CancelJobMessage>;

/** A pull request the host is to address in a change set. */
export const MergeRepositorySpec = z.object({
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  prNumber: z.number().int().min(1),
  url: z.url().max(500),
  /** Position in the project's merge order (FR-MERGE-04), 0 first. */
  mergeOrder: z.number().int().min(0),
});
export type MergeRepositorySpec = z.infer<typeof MergeRepositorySpec>;

/**
 * Merge a change set in merge order (FR-MERGE-03/04). The host first checks all PRs (`gh pr view`), merges only
 * if all are mergeable, and replies with `mergeResult`. `runnerId` addresses the job's container.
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

/** Query the state of a change set's PRs (FR-CHAT-06); the host replies with `prStatus`. */
export const RefreshChangeSetMessage = z.object({
  type: z.literal("refreshChangeSet"),
  jobId: z.uuid(),
  changeSetId: z.uuid(),
  runnerId: z.uuid(),
  repositories: z.array(MergeRepositorySpec).min(1).max(100),
});
export type RefreshChangeSetMessage = z.infer<typeof RefreshChangeSetMessage>;

/** Start a sign-in with a provider; the host replies with `loginFlow` (link, device code). Only the host's owner. */
export const StartLoginMessage = z.object({ type: z.literal("startLogin"), flowId: z.uuid(), provider: LoginProvider });
export type StartLoginMessage = z.infer<typeof StartLoginMessage>;

/** Confirmation code the person pasted in the browser after signing in (Claude). Is not stored. */
export const LoginCodeMessage = z.object({ type: z.literal("loginCode"), flowId: z.uuid(), code: LoginCode });
export type LoginCodeMessage = z.infer<typeof LoginCodeMessage>;

export const CancelLoginMessage = z.object({ type: z.literal("cancelLogin"), flowId: z.uuid() });
export type CancelLoginMessage = z.infer<typeof CancelLoginMessage>;

/** Re-check sign-ins: forget rejections (e.g. after a sign-in in the terminal) and report the status. */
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
  RunConnectorMessage,
  CancelConnectorRunMessage,
]);
export type ServerToHostMessage = z.infer<typeof ServerToHostMessage>;

/** Parses a raw WebSocket message (JSON text) with the schema; `undefined` if it is invalid. */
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
