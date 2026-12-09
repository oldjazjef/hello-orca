import { BadRequestException, ForbiddenException, Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import {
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
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { harnessScheduleState, type JobRow, jobs, projectHarnessPlugins, runners } from "../db/schema.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { loadSecretKey, SecretBox } from "./secret-box.js";
import { resolveTarget } from "../plans/coordinator.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/** Der Stand eines bestimmten Plugins aus der Liste aller Zustände (ohne Typzusicherung über das Diskriminanten-Feld). */
function stateOf<K extends HarnessPluginId>(states: readonly HarnessPluginState[], id: K): Extract<HarnessPluginState, { id: K }> {
  const found = states.find((state): state is Extract<HarnessPluginState, { id: K }> => state.id === id);
  if (found === undefined) {
    throw new Error(`Plugin ${id} fehlt im Katalog.`);
  }
  return found;
}

/** Der Zustand eines Plugins ohne gespeicherte Einstellung: Vorgabe des Katalogs mit den Vorgaben der Schemas. */
function defaultState(id: HarnessPluginId): HarnessPluginState {
  const info = HARNESS_PLUGINS.find((plugin) => plugin.id === id);
  const parsed = parseHarnessState(id, info?.defaultEnabled ?? false, {});
  if (!parsed.ok) {
    throw new Error(`Vorgabe von ${id} ist ungültig: ${parsed.error}`);
  }
  return parsed.state;
}

/** Wendet `apply` auf die festen (nicht als `${NAME}` verwiesenen) Werte der `env`-Einträge eigener MCP-Server an; sie gelten als Geheimnisse. */
function mapMcpEnv(servers: readonly CustomMcpServer[], apply: (value: string, server: CustomMcpServer, name: string) => string): CustomMcpServer[] {
  return servers.map((server) => ({
    ...server,
    env: Object.fromEntries(Object.entries(server.env).map(([name, value]) => [name, value === "" || isEnvReference(value) ? value : apply(value, server, name)])),
  }));
}

/** Ersetzt die Werte geheimer Variablen und fester MCP-Umgebungswerte durch einen leeren Text: Geheimnisse verlassen den Server nie. */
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
 * Plugin-System des Harness: Zustand und Konfiguration der Plugins je Projekt und ihre Auflösung für einen Job. Die
 * Plugins des Katalogs (`HARNESS_PLUGINS`) sind fest; je Projekt steht nur, ob sie an sind und wie sie eingestellt sind.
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

  /** Verschlüsselt Geheimnisse, die ein früherer Stand im Klartext gespeichert hat. */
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

  /** Für die Datenbank: geheime Werte verschlüsselt. */
  private sealed(state: HarnessPluginState): HarnessPluginState {
    return this.mapSecrets(state, (value) => this.secrets.encrypt(value));
  }

  /** Alle Plugins eines Projekts: gespeicherte Einstellungen, sonst die Vorgaben. Ungültige gespeicherte Werte fallen auf die Vorgabe zurück. */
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

  /** Antwort der API: Geheimnisse sind leer. */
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

  /** Wirft 403 mit deutscher Meldung, wenn das Plugin im Projekt ausgeschaltet ist (für die Endpunkte der Agents). */
  async requireEnabled(projectId: string, id: HarnessPluginId): Promise<void> {
    if (!(await this.isEnabled(projectId, id))) {
      const title = HARNESS_PLUGINS.find((plugin) => plugin.id === id)?.title ?? id;
      throw new ForbiddenException(`Das Plugin «${title}» ist in diesem Projekt ausgeschaltet (Einstellungen → Harness).`);
    }
  }

  /** Ändert Schalter und/oder Konfiguration eines Plugins (Owner und Admins, geprüft im Controller). */
  async update(membership: WorkspaceMembership, projectId: string, id: HarnessPluginId, request: UpdateHarnessPluginRequest): Promise<HarnessResponse> {
    const current = stateOf(await this.load(projectId), id);
    const enabled = request.enabled ?? current.enabled;
    const parsed = parseHarnessState(id, enabled, request.config === undefined ? current.config : request.config);
    if (!parsed.ok) {
      throw new BadRequestException(parsed.error);
    }
    const next = this.withKeptSecrets(parsed.state, current);
    await this.checkReferences(projectId, next);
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
        target: { projectId, plugin: id, enabled: next.enabled ? "an" : "aus" },
      });
    });
    if (next.id === "schedule") {
      const keep = next.config.entries.map((entry) => entry.id);
      await this.db
        .delete(harnessScheduleState)
        .where(and(eq(harnessScheduleState.projectId, projectId), keep.length === 0 ? undefined : notInArray(harnessScheduleState.entryId, keep)));
    }
    if (id === "sandbox") {
      await this.announceRunnerLimits(projectId);
    }
    return this.list(projectId);
  }

  /** Ein geheimer Wert, der leer ankommt, behält den gespeicherten (die API gibt Geheimnisse nie zurück). */
  private withKeptSecrets(next: HarnessPluginState, current: HarnessPluginState): HarnessPluginState {
    if (next.id === "mcp-servers") {
      // Feste MCP-Umgebungswerte kommen leer zurück (maskiert): den gespeicherten Wert desselben Servers und Namens behalten.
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
        throw new BadRequestException(`Für das Geheimnis ${variable.name} fehlt der Wert.`);
      }
      return { ...variable, value: kept.value };
    });
    return { ...next, config: { variables } };
  }

  /** Geplante Jobs dürfen nur auf Agents und Teams des Projekts zeigen. */
  private async checkReferences(projectId: string, state: HarnessPluginState): Promise<void> {
    if (state.id !== "schedule") {
      return;
    }
    for (const entry of state.config.entries) {
      if ((await resolveTarget(this.db, projectId, entry.target)) === undefined) {
        throw new BadRequestException(`Das Ziel @${entry.target} von «${entry.title}» gibt es im Projekt nicht (oder das Team hat keinen Agent).`);
      }
    }
  }

  /** Grenzen aus dem Plugin «Sandbox»; leer, wenn es aus ist oder nichts eingestellt ist. */
  async runnerLimits(projectId: string): Promise<RunnerLimits> {
    const sandbox = stateOf(await this.load(projectId), "sandbox");
    if (!sandbox.enabled) {
      return {};
    }
    const { cpus, memoryMb, pidsLimit } = sandbox.config;
    return { ...(cpus === null ? {} : { cpus }), ...(memoryMb === null ? {} : { memoryMb }), ...(pidsLimit === null ? {} : { pidsLimit }) };
  }

  /**
   * Netzwerkrichtlinie eines Runners aus dem Plugin «Netzwerk»: eingeschaltet die Allowlist (eingebaute Liste plus Hosts des
   * Projekts), ausgeschaltet offen. Sie gilt ab dem nächsten Start des Runners.
   */
  async networkPolicy(projectId: string): Promise<NetworkPolicy> {
    const network = stateOf(await this.load(projectId), "network");
    return networkPolicyOf(network.enabled, network.config);
  }

  /** Schickt die neuen Grenzen an die Hosts der laufenden Runner des Projekts (`docker update`). */
  private async announceRunnerLimits(projectId: string): Promise<void> {
    const active = await this.db
      .select({ id: runners.id, hostId: runners.hostId })
      .from(runners)
      .where(and(eq(runners.projectId, projectId), inArray(runners.state, ["starting", "running"])));
    for (const runner of active) {
      await this.pubsub.publish({ type: "hostRunnerLimits", hostId: runner.hostId, runnerId: runner.id, projectId });
    }
  }

  /** Ersetzt den Text des Projektgedächtnisses (Werkzeug `memory_write` und Editor). */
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

  /** Ob das Projektgedächtnis an ist (für `memory_write`). */
  async memoryEnabled(projectId: string): Promise<boolean> {
    return stateOf(await this.load(projectId), "memory").enabled;
  }

  /**
   * Der Harness eines Jobs für den Host: die eingeschalteten Plugins aufgelöst zu dem, was der Host im Runner einrichtet.
   * Wird erst beim Zuweisen gebaut, damit Änderungen am Projekt auch für wartende Jobs gelten.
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
    const resumeSessionId = await this.sessionToResume(job, stateOf(states, "session"));
    const writes = !job.coordinator && job.permissionMode !== "read_only";
    return {
      ...DEFAULT_JOB_HARNESS,
      scratchpad: scratchpad.enabled,
      board: board.enabled,
      browser: browser.enabled,
      mcpServers: mcp.enabled ? mcp.config.servers.filter((server) => server.enabled).map(({ name, command, args, env }) => ({ name, command, args, env })) : [],
      env: environment.enabled ? environment.config.variables.map(({ name, value, secret }) => ({ name, value, secret })) : [],
      ...(verify.enabled && verify.config.command !== null && writes
        ? { verify: { command: verify.config.command, maxRepairRounds: verify.config.maxRepairRounds, failIfRed: verify.config.failIfRed, timeoutSec: verify.config.timeoutSec } }
        : {}),
      ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
      ...(usage.enabled && usage.config.maxCostUsdPerJob !== null && job.capability === "claude" ? { maxCostUsd: usage.config.maxCostUsdPerJob } : {}),
      ...(memory.enabled ? { memoryEnabled: true } : {}),
      ...(memory.enabled && memory.config.text.trim() !== "" ? { memory: memory.config.text.trim() } : {}),
    };
  }

  /** Die Sitzung des Vorgängers (neuer Versuch oder Folgeauftrag), wenn das Plugin an ist, beide dieselbe CLI (Claude) nutzen und die Sitzung bekannt ist. */
  private async sessionToResume(job: JobRow, session: Extract<HarnessPluginState, { id: "session" }>): Promise<string | undefined> {
    if (!session.enabled || job.continuesJobId === null || job.capability !== "claude") {
      return undefined;
    }
    const isRetry = job.retryOfJobId === job.continuesJobId;
    if (isRetry ? !session.config.onRetry : !session.config.onFollowUp) {
      return undefined;
    }
    const [origin] = await this.db.select({ sessionId: jobs.sessionId, capability: jobs.capability }).from(jobs).where(eq(jobs.id, job.continuesJobId)).limit(1);
    return origin?.capability === "claude" && origin.sessionId !== null ? origin.sessionId : undefined;
  }
}
