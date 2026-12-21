import { BadRequestException, ForbiddenException, Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import {
  type ChainLimitsConfig,
  DEFAULT_JOB_HARNESS,
  type EnvVariable,
  HARNESS_PLUGINS,
  HarnessPluginId,
  HarnessPluginState,
  type HarnessResponse,
  isEnvReference,
  type JobHarness,
  type CustomMcpServer,
  type NetworkPolicy,
  networkPolicyOf,
  parseHarnessState,
  type RunnerLimits,
  type UpdateHarnessPluginRequest,
} from "@orca/protocol";
import { and, eq, inArray } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { type JobRow, jobs, projectHarnessPlugins, runners } from "../db/schema.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { loadSecretKey, SecretBox } from "./secret-box.js";
import { shouldResume } from "./should-resume.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/** The state of a specific plugin from the list of all states (without a type assertion on the discriminant field). */
function stateOf<K extends HarnessPluginId>(states: readonly HarnessPluginState[], id: K): Extract<HarnessPluginState, { id: K }> {
  const found = states.find((state): state is Extract<HarnessPluginState, { id: K }> => state.id === id);
  if (found === undefined) {
    throw new Error(`Plugin ${id} is missing from the catalog.`);
  }
  return found;
}

/** The state of a plugin without a stored setting: the catalog's default with the schemas' defaults. */
function defaultState(id: HarnessPluginId): HarnessPluginState {
  const info = HARNESS_PLUGINS.find((plugin) => plugin.id === id);
  const parsed = parseHarnessState(id, info?.defaultEnabled ?? false, {});
  if (!parsed.ok) {
    throw new Error(`Default of ${id} is invalid: ${parsed.error}`);
  }
  return parsed.state;
}

/** Applies `apply` to the fixed values (not referenced as `${NAME}`) of the `env` entries of custom MCP servers; they count as secrets. */
function mapMcpEnv(servers: readonly CustomMcpServer[], apply: (value: string, server: CustomMcpServer, name: string) => string): CustomMcpServer[] {
  return servers.map((server) => ({
    ...server,
    env: Object.fromEntries(Object.entries(server.env).map(([name, value]) => [name, value === "" || isEnvReference(value) ? value : apply(value, server, name)])),
  }));
}

/** Replaces the values of secret variables and fixed MCP environment values with an empty text: secrets never leave the server. */
function maskSecrets(state: HarnessPluginState): HarnessPluginState {
  if (state.id === "mcp-servers") {
    return { ...state, config: { servers: mapMcpEnv(state.config.servers, () => "") } };
  }
  if (state.id !== "environment") {
    return state;
  }
  return { ...state, config: { variables: state.config.variables.map((variable): EnvVariable => (variable.secret ? { ...variable, value: "" } : variable)) } };
}

/**
 * Plugin system of the harness: state and configuration of the plugins per project and their resolution for a job. The
 * plugins of the catalog (`HARNESS_PLUGINS`) are fixed; per project only whether they are on and how they are configured is stored.
 */
@Injectable()
export class HarnessService implements OnModuleInit {
  private readonly secrets: SecretBox;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly audit: AuditService,
  ) {
    this.secrets = new SecretBox(loadSecretKey(config.dataDir, config.secretKey));
  }

  /** Encrypts secrets that an earlier state stored in plaintext. */
  async onModuleInit(): Promise<void> {
    const rows = await this.db.select().from(projectHarnessPlugins).where(inArray(projectHarnessPlugins.pluginId, ["environment", "mcp-servers"]));
    for (const row of rows) {
      const id = HarnessPluginId.safeParse(row.pluginId);
      const parsed = id.success ? parseHarnessState(id.data, row.enabled, row.config) : undefined;
      if (parsed?.ok !== true) {
        continue;
      }
      const sealed = this.sealed(parsed.state);
      if (JSON.stringify(sealed.config) !== JSON.stringify(parsed.state.config)) {
        await this.db
          .update(projectHarnessPlugins)
          .set({ config: sealed.config })
          .where(and(eq(projectHarnessPlugins.projectId, row.projectId), eq(projectHarnessPlugins.pluginId, row.pluginId)));
      }
    }
  }

  private mapSecrets(state: HarnessPluginState, apply: (value: string) => string): HarnessPluginState {
    if (state.id === "mcp-servers") {
      return { ...state, config: { servers: mapMcpEnv(state.config.servers, apply) } };
    }
    if (state.id !== "environment") {
      return state;
    }
    return { ...state, config: { variables: state.config.variables.map((variable): EnvVariable => (variable.secret && variable.value !== "" ? { ...variable, value: apply(variable.value) } : variable)) } };
  }

  /** For the database: secret values encrypted. */
  private sealed(state: HarnessPluginState): HarnessPluginState {
    return this.mapSecrets(state, (value) => this.secrets.encrypt(value));
  }

  /** All plugins of a project: stored settings, otherwise the defaults. Invalid stored values fall back to the default. */
  async load(projectId: string): Promise<HarnessPluginState[]> {
    const rows = await this.db.select().from(projectHarnessPlugins).where(eq(projectHarnessPlugins.projectId, projectId));
    return HARNESS_PLUGINS.map((info) => {
      const row = rows.find((candidate) => candidate.pluginId === info.id);
      if (row === undefined) {
        return defaultState(info.id);
      }
      const parsed = parseHarnessState(info.id, row.enabled, row.config);
      return parsed.ok ? this.mapSecrets(parsed.state, (value) => this.secrets.decrypt(value)) : defaultState(info.id);
    });
  }

  /** Response of the API: secrets are empty. */
  async list(projectId: string): Promise<HarnessResponse> {
    const states = await this.load(projectId);
    return { plugins: states.map(maskSecrets), enabled: states.filter((state) => state.enabled).map((state) => state.id) };
  }

  async enabledIds(projectId: string): Promise<HarnessPluginId[]> {
    return (await this.load(projectId)).filter((state) => state.enabled).map((state) => state.id);
  }

  async isEnabled(projectId: string, id: HarnessPluginId): Promise<boolean> {
    return (await this.enabledIds(projectId)).includes(id);
  }

  /** Throws 403 with an English message if the plugin is switched off in the project (for the agents' endpoints). */
  async requireEnabled(projectId: string, id: HarnessPluginId): Promise<void> {
    if (!(await this.isEnabled(projectId, id))) {
      const title = HARNESS_PLUGINS.find((plugin) => plugin.id === id)?.title ?? id;
      throw new ForbiddenException(`The plugin "${title}" is switched off in this project (Settings → Harness).`);
    }
  }

  /** Changes the switch and/or configuration of a plugin (owners and admins, checked in the controller). */
  async update(membership: WorkspaceMembership, projectId: string, id: HarnessPluginId, request: UpdateHarnessPluginRequest): Promise<HarnessResponse> {
    const current = stateOf(await this.load(projectId), id);
    const enabled = request.enabled ?? current.enabled;
    const parsed = parseHarnessState(id, enabled, request.config === undefined ? current.config : request.config);
    if (!parsed.ok) {
      throw new BadRequestException(parsed.error);
    }
    const next = this.withKeptSecrets(parsed.state, current);
    const stored = this.sealed(next);
    await this.db.transaction(async (tx) => {
      await tx
        .insert(projectHarnessPlugins)
        .values({ projectId, pluginId: id, enabled: next.enabled, config: stored.config, updatedByUserId: membership.userId })
        .onConflictDoUpdate({
          target: [projectHarnessPlugins.projectId, projectHarnessPlugins.pluginId],
          set: { enabled: next.enabled, config: stored.config, updatedAt: new Date(), updatedByUserId: membership.userId },
        });
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "harness.changed",
        target: { projectId, plugin: id, enabled: next.enabled ? "on" : "off" },
      });
    });
    if (id === "sandbox") {
      await this.announceRunnerLimits(projectId);
    }
    return this.list(projectId);
  }

  /** A secret value that arrives empty keeps the stored one (the API never returns secrets). */
  private withKeptSecrets(next: HarnessPluginState, current: HarnessPluginState): HarnessPluginState {
    if (next.id === "mcp-servers") {
      // Fixed MCP environment values come back empty (masked): keep the stored value of the same server and name.
      const stored = current.id === "mcp-servers" ? current.config.servers : [];
      const servers = next.config.servers.map((server): CustomMcpServer => {
        const before = stored.find((candidate) => candidate.name === server.name);
        return { ...server, env: Object.fromEntries(Object.entries(server.env).map(([name, value]) => [name, value === "" ? (before?.env[name] ?? "") : value])) };
      });
      return { ...next, config: { servers } };
    }
    if (next.id !== "environment") {
      return next;
    }
    const stored = current.id === "environment" ? current.config.variables : [];
    const variables = next.config.variables.map((variable): EnvVariable => {
      if (!variable.secret || variable.value !== "") {
        return variable;
      }
      const kept = stored.find((candidate) => candidate.name === variable.name && candidate.secret);
      if (kept === undefined || kept.value === "") {
        throw new BadRequestException(`The value is missing for the secret ${variable.name}.`);
      }
      return { ...variable, value: kept.value };
    });
    return { ...next, config: { variables } };
  }

  /** Limits from the plugin "Sandbox"; empty if it is off or nothing is set. */
  async runnerLimits(projectId: string): Promise<RunnerLimits> {
    const sandbox = stateOf(await this.load(projectId), "sandbox");
    if (!sandbox.enabled) {
      return {};
    }
    const { cpus, memoryMb, pidsLimit } = sandbox.config;
    return { ...(cpus === null ? {} : { cpus }), ...(memoryMb === null ? {} : { memoryMb }), ...(pidsLimit === null ? {} : { pidsLimit }) };
  }

  /**
   * Network policy of a runner from the plugin "Network": when on, the allowlist (built-in list plus the project's
   * hosts), when off, open. It applies from the runner's next start.
   */
  async networkPolicy(projectId: string): Promise<NetworkPolicy> {
    const network = stateOf(await this.load(projectId), "network");
    return networkPolicyOf(network.enabled, network.config);
  }

  /** Sends the new limits to the hosts of the project's running runners (`docker update`). */
  private async announceRunnerLimits(projectId: string): Promise<void> {
    const active = await this.db
      .select({ id: runners.id, hostId: runners.hostId })
      .from(runners)
      .where(and(eq(runners.projectId, projectId), inArray(runners.state, ["starting", "running"])));
    for (const runner of active) {
      await this.pubsub.publish({ type: "hostRunnerLimits", hostId: runner.hostId, runnerId: runner.id, projectId });
    }
  }

  /** Replaces the text of the project memory (tool `memory_write` and editor). */
  async writeMemory(projectId: string, text: string, userId: string | null): Promise<void> {
    const current = stateOf(await this.load(projectId), "memory");
    await this.db
      .insert(projectHarnessPlugins)
      .values({ projectId, pluginId: "memory", enabled: current.enabled, config: { text }, updatedByUserId: userId })
      .onConflictDoUpdate({
        target: [projectHarnessPlugins.projectId, projectHarnessPlugins.pluginId],
        set: { config: { text }, updatedAt: new Date(), updatedByUserId: userId },
      });
  }

  /** The loop protection's limits of the project; `undefined` if the "Limits" plugin is off. */
  async chainLimits(projectId: string): Promise<ChainLimitsConfig | undefined> {
    const limits = stateOf(await this.load(projectId), "limits");
    return limits.enabled ? limits.config : undefined;
  }

  /** Whether the project memory is on (for `memory_write`). */
  async memoryEnabled(projectId: string): Promise<boolean> {
    return stateOf(await this.load(projectId), "memory").enabled;
  }

  /**
   * A job's harness for the host: the switched-on plugins resolved to what the host sets up in the runner.
   * Only built on assignment so that changes to the project also apply to waiting jobs.
   */
  async resolveForJob(job: JobRow): Promise<JobHarness> {
    const states = await this.load(job.projectId);
    const scratchpad = stateOf(states, "scratchpad");
    const board = stateOf(states, "board");
    const browser = stateOf(states, "browser");
    const mcp = stateOf(states, "mcp-servers");
    const environment = stateOf(states, "environment");
    const verify = stateOf(states, "verify");
    const usage = stateOf(states, "usage");
    const memory = stateOf(states, "memory");
    const resume = await this.sessionToResume(job, stateOf(states, "session"));
    const economy = stateOf(states, "economy");
    const writes = !job.coordinator && job.permissionMode !== "read_only";
    return {
      ...DEFAULT_JOB_HARNESS,
      scratchpad: scratchpad.enabled,
      board: board.enabled,
      browser: browser.enabled,
      mcpServers: mcp.enabled ? mcp.config.servers.filter((server) => server.enabled).map(({ name, command, args, env }) => ({ name, command, args, env })) : [],
      env: environment.enabled ? environment.config.variables.map(({ name, value, secret }) => ({ name, value, secret })) : [],
      ...(verify.enabled && (verify.config.command !== null || verify.config.autoDetect) && writes
        ? { verify: { command: verify.config.command, maxRepairRounds: verify.config.maxRepairRounds, failIfRed: verify.config.failIfRed, timeoutSec: verify.config.timeoutSec } }
        : {}),
      ...resume,
      ...(economy.enabled ? { economy: economy.config } : {}),
      ...(usage.enabled && usage.config.maxCostUsdPerJob !== null && job.capability === "claude" ? { maxCostUsd: usage.config.maxCostUsdPerJob } : {}),
      ...(memory.enabled ? { memoryEnabled: true } : {}),
      ...(memory.enabled && memory.config.text.trim() !== "" ? { memory: memory.config.text.trim() } : {}),
    };
  }

  /**
   * The predecessor's session (new attempt or follow-up task) if the plugin is on, both use the same CLI (Claude or
   * Codex), the session is known and resuming it is worth it (`shouldResume`).
   */
  private async sessionToResume(job: JobRow, session: Extract<HarnessPluginState, { id: "session" }>): Promise<Pick<JobHarness, "resumeSessionId" | "resumeSameRole"> | undefined> {
    if (!session.enabled || job.continuesJobId === null) {
      return undefined;
    }
    const isRetry = job.retryOfJobId === job.continuesJobId;
    if (isRetry ? !session.config.onRetry : !session.config.onFollowUp) {
      return undefined;
    }
    const [origin] = await this.db.select().from(jobs).where(eq(jobs.id, job.continuesJobId)).limit(1);
    if (origin?.capability !== job.capability || origin.sessionId === null) {
      return undefined;
    }
    const worthIt = shouldResume({
      contextTokens: origin.contextTokens,
      maxColdTokens: session.config.maxColdTokens,
      finishedAt: origin.finishedAt,
      now: new Date(),
      capability: job.capability,
      onProvider: origin.providerId !== null,
    });
    if (!worthIt) {
      return undefined;
    }
    const resumeSameRole = origin.agentId === job.agentId && origin.teamPrompt === job.teamPrompt && origin.agentPrompt === job.agentPrompt && origin.permissionMode === job.permissionMode;
    return { resumeSessionId: origin.sessionId, resumeSameRole };
  }
}
