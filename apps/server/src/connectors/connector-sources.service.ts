import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { checkSettings } from "@orca/connectors";
import {
  type ConnectorManifest,
  type ConnectorSettingValues,
  type ConnectorSource,
  type CreateKnowledgeSourceRequest,
  DEFAULT_KNOWLEDGE_SOURCE_LIMITS,
  HOST_CONNECTORS_CAPABILITY,
  isTimeZone,
  type KnowledgeSourceLimits,
  type KnowledgeSourceAgentOption,
  type KnowledgeSourceHostOption,
  type KnowledgeSourceListResponse,
  type KnowledgeSourceSaved,
  type KnowledgeSyncRun,
  KNOWLEDGE_SOURCES_MAX_PER_PROJECT,
  nextScheduleRun,
  SCHEDULE_DEFAULT_TIMEZONE,
  type ScheduleTrigger,
  type UpdateKnowledgeSourceRequest,
  utcDay,
} from "@orca/protocol";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { hosts, knowledgeDocuments, knowledgeSourceConfigs, knowledgeSyncRuns, type KnowledgeSourceConfigRow, type KnowledgeSyncRunRow, projectAgents, runners } from "../db/schema.js";
import { loadSecretKey, SecretBox } from "../harness/secret-box.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { ConnectorRegistryService } from "./connector-registry.service.js";
import { PENDING_DOCUMENT } from "./connector-sql.js";
import { newWebhookToken, sha256 } from "./connector-util.js";

export function webhookPathOf(sourceId: string): string {
  return `/api/knowledge/sources/${sourceId}/webhook`;
}

/** The decrypted secrets of a source: `{ key: value }`. */
export type SourceSecrets = Record<string, string>;

/**
 * The sources of a project: a connector with its settings, host, schedule and cost brake. Secret values are encrypted
 * (the same key as the harness secrets), never returned and never logged.
 */
@Injectable()
export class ConnectorSourcesService {
  private readonly secretBox: SecretBox;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly registry: ConnectorRegistryService,
  ) {
    this.secretBox = new SecretBox(loadSecretKey(config.dataDir, config.secretKey));
  }

  // ------------------------------------------------------------------ Secrets

  decryptSecrets(row: Pick<KnowledgeSourceConfigRow, "secretsEncrypted">): SourceSecrets {
    if (row.secretsEncrypted === "") {
      return {};
    }
    const parsed: unknown = JSON.parse(this.secretBox.decrypt(row.secretsEncrypted));
    if (typeof parsed !== "object" || parsed === null) {
      return {};
    }
    return Object.fromEntries(Object.entries(parsed).flatMap(([key, value]) => (typeof value === "string" ? [[key, value] as const] : [])));
  }

  private encryptSecrets(secrets: SourceSecrets): string {
    return Object.keys(secrets).length === 0 ? "" : this.secretBox.encrypt(JSON.stringify(secrets));
  }

  // ------------------------------------------------------------------ Reading

  /** The pickers for the UI: hosts of the workspace and agents of the project. */
  private async options(workspaceId: string, projectId: string): Promise<{ hosts: KnowledgeSourceHostOption[]; agents: KnowledgeSourceAgentOption[] }> {
    const hostRows = await this.db.select().from(hosts).where(and(eq(hosts.workspaceId, workspaceId), isNull(hosts.revokedAt))).orderBy(asc(hosts.name), asc(hosts.id));
    const withRunner = new Set((await this.db.selectDistinct({ hostId: runners.hostId }).from(runners).where(eq(runners.projectId, projectId))).map((row) => row.hostId));
    const agentRows = await this.db.select().from(projectAgents).where(and(eq(projectAgents.projectId, projectId), eq(projectAgents.coordinator, false))).orderBy(asc(projectAgents.position), asc(projectAgents.handle));
    return {
      hosts: hostRows.map((host) => ({ id: host.id, name: host.name, online: host.status === "online", supportsConnectors: host.capabilities.some((capability) => capability.name === HOST_CONNECTORS_CAPABILITY), hasRunner: withRunner.has(host.id) })),
      agents: agentRows.map((agent) => ({ id: agent.id, handle: agent.handle, name: agent.name, capability: agent.capability, model: agent.model })),
    };
  }

  async list(membership: WorkspaceMembership, projectId: string): Promise<KnowledgeSourceListResponse> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const rows = await this.db.select().from(knowledgeSourceConfigs).where(eq(knowledgeSourceConfigs.projectId, projectId)).orderBy(asc(knowledgeSourceConfigs.createdAt), asc(knowledgeSourceConfigs.id));
    const options = await this.options(membership.workspaceId, projectId);
    const connectors = await this.registry.list();
    const sources = await this.views(rows, options);
    return { sources, connectors, hosts: options.hosts, agents: options.agents };
  }

  async get(membership: WorkspaceMembership, projectId: string, sourceId: string): Promise<ConnectorSource> {
    const row = await this.row(membership.workspaceId, projectId, sourceId);
    const options = await this.options(membership.workspaceId, projectId);
    const [view] = await this.views([row], options);
    if (view === undefined) {
      throw new NotFoundException("Source not found.");
    }
    return view;
  }

  /** The source row; 404 if it is not in the project (or the project not in the workspace). */
  async row(workspaceId: string, projectId: string, sourceId: string): Promise<KnowledgeSourceConfigRow> {
    await requireProject(this.db, workspaceId, projectId);
    const [row] = await this.db.select().from(knowledgeSourceConfigs).where(and(eq(knowledgeSourceConfigs.id, sourceId), eq(knowledgeSourceConfigs.projectId, projectId))).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Source not found.");
    }
    return row;
  }

  private async views(rows: readonly KnowledgeSourceConfigRow[], options: { hosts: KnowledgeSourceHostOption[]; agents: KnowledgeSourceAgentOption[] }): Promise<ConnectorSource[]> {
    if (rows.length === 0) {
      return [];
    }
    const ids = rows.map((row) => row.id);
    const connectors = new Map((await this.registry.list()).map((info) => [info.manifest.id, info.manifest.name]));
    const documentCounts = await this.db
      .select({ sourceId: knowledgeDocuments.sourceId, documents: sql<number>`count(*) filter (where ${knowledgeDocuments.deletedAt} is null)::int`, pending: sql<number>`count(*) filter (where ${PENDING_DOCUMENT})::int` })
      .from(knowledgeDocuments)
      .where(inArray(knowledgeDocuments.sourceId, ids))
      .groupBy(knowledgeDocuments.sourceId);
    const counts = new Map(documentCounts.map((row) => [row.sourceId, row]));
    const runs = await this.db
      .selectDistinctOn([knowledgeSyncRuns.sourceId], { run: knowledgeSyncRuns, hostName: hosts.name })
      .from(knowledgeSyncRuns)
      .leftJoin(hosts, eq(hosts.id, knowledgeSyncRuns.hostId))
      .where(and(inArray(knowledgeSyncRuns.sourceId, ids), eq(knowledgeSyncRuns.mode, "sync")))
      .orderBy(knowledgeSyncRuns.sourceId, desc(knowledgeSyncRuns.createdAt), desc(knowledgeSyncRuns.id));
    const lastRuns = new Map(runs.map((row) => [row.run.sourceId, row]));
    const jobNumbers = await this.jobNumbers(runs.flatMap((row) => (row.run.extractionJobId === null ? [] : [row.run.extractionJobId])));
    const today = utcDay(new Date());
    return rows.map((row) => {
      const count = counts.get(row.id);
      const last = lastRuns.get(row.id);
      const agent = options.agents.find((candidate) => candidate.id === row.extractionAgentId);
      const sameDay = row.counterDay === today;
      return {
        id: row.id,
        projectId: row.projectId,
        connectorId: row.connectorId,
        connectorName: connectors.get(row.connectorId) ?? row.connectorId,
        name: row.name,
        settings: row.settings,
        secretKeys: [...row.secretKeys].sort(),
        hostId: row.hostId,
        hostName: options.hosts.find((host) => host.id === row.hostId)?.name ?? null,
        schedule: row.schedule,
        timezone: row.timezone,
        nextSyncAt: row.nextSyncAt === null ? null : toIso(row.nextSyncAt),
        enabled: row.enabled,
        networkMode: row.networkMode,
        limits: { maxDocumentsPerSync: row.maxDocumentsPerSync, maxExtractionJobsPerDay: row.maxExtractionJobsPerDay, maxCharsPerDay: row.maxCharsPerDay },
        counters: {
          day: today,
          extractionJobsToday: sameDay ? row.extractionJobsToday : 0,
          charsToday: sameDay ? row.charsToday : 0,
          documents: count?.documents ?? 0,
          pendingExtraction: count?.pending ?? 0,
          syncsTotal: row.syncsTotal,
          extractionJobsTotal: row.extractionJobsTotal,
        },
        extractionAgentId: row.extractionAgentId,
        extractionAgentHandle: agent?.handle ?? null,
        webhookEnabled: row.webhookTokenHash !== null,
        webhookPath: webhookPathOf(row.id),
        lastSync: last === undefined ? null : runView(last.run, last.hostName, jobNumbers),
        createdAt: toIso(row.createdAt),
        updatedAt: toIso(row.updatedAt),
      };
    });
  }

  private async jobNumbers(jobIds: readonly string[]): Promise<Map<string, number>> {
    if (jobIds.length === 0) {
      return new Map();
    }
    const rows = await this.db.execute<{ id: string; number: number }>(sql`select id, number from jobs where id in ${jobIds}`);
    return new Map(rows.map((row) => [row.id, row.number]));
  }

  /** Runs of a source, newest first (also used by the controller). */
  async runs(membership: WorkspaceMembership, projectId: string, sourceId: string, limit = 30): Promise<KnowledgeSyncRun[]> {
    await this.row(membership.workspaceId, projectId, sourceId);
    const rows = await this.db
      .select({ run: knowledgeSyncRuns, hostName: hosts.name })
      .from(knowledgeSyncRuns)
      .leftJoin(hosts, eq(hosts.id, knowledgeSyncRuns.hostId))
      .where(eq(knowledgeSyncRuns.sourceId, sourceId))
      .orderBy(desc(knowledgeSyncRuns.createdAt), desc(knowledgeSyncRuns.id))
      .limit(limit);
    const jobNumbers = await this.jobNumbers(rows.flatMap((row) => (row.run.extractionJobId === null ? [] : [row.run.extractionJobId])));
    return rows.map((row) => runView(row.run, row.hostName, jobNumbers));
  }

  /** A run as the API shows it. */
  async runDto(run: KnowledgeSyncRunRow): Promise<KnowledgeSyncRun> {
    const [host] = run.hostId === null ? [] : await this.db.select({ name: hosts.name }).from(hosts).where(eq(hosts.id, run.hostId)).limit(1);
    return runView(run, host?.name ?? null, new Map());
  }

  // ------------------------------------------------------------------ Writing

  /** Checks the settings and secrets against the manifest; returns the values to store. */
  private validate(
    manifest: ConnectorManifest,
    settings: ConnectorSettingValues,
    secrets: SourceSecrets,
  ): { settings: ConnectorSettingValues; pathKeys: string[] } {
    const secretFields = new Set(manifest.settings.filter((field) => field.secret).map((field) => field.key));
    for (const key of Object.keys(secrets)) {
      if (!secretFields.has(key)) {
        throw new BadRequestException(`"${key}" is not a secret setting of this connector.`);
      }
    }
    const checked = checkSettings(manifest, settings, new Set(Object.keys(secrets)));
    if (!checked.ok) {
      throw new BadRequestException({ message: checked.errors.join(" "), issues: checked.errors.map((message) => ({ path: [], message })) });
    }
    const pathKeys = manifest.settings.filter((field) => field.kind === "path" && checked.settings[field.key] !== undefined).map((field) => field.key);
    return { settings: checked.settings, pathKeys };
  }

  private async checkHost(workspaceId: string, hostId: string | null | undefined, pathKeys: readonly string[], actingUserId: string): Promise<string | null> {
    if (hostId === null || hostId === undefined) {
      if (pathKeys.length > 0) {
        throw new BadRequestException("A folder on a host can only be read from a host you choose: pick the host that has the folder.");
      }
      return null;
    }
    const [host] = await this.db.select().from(hosts).where(and(eq(hosts.id, hostId), eq(hosts.workspaceId, workspaceId), isNull(hosts.revokedAt))).limit(1);
    if (host === undefined) {
      throw new BadRequestException("This host does not exist in the workspace.");
    }
    if (pathKeys.length > 0 && host.ownerUserId !== actingUserId) {
      throw new ForbiddenException("Only the owner of a host may let a connector read a folder of that host.");
    }
    return host.id;
  }

  private async checkAgent(projectId: string, agentId: string | null | undefined): Promise<string | null> {
    if (agentId === null || agentId === undefined) {
      return null;
    }
    const [agent] = await this.db.select({ id: projectAgents.id }).from(projectAgents).where(and(eq(projectAgents.id, agentId), eq(projectAgents.projectId, projectId), eq(projectAgents.coordinator, false))).limit(1);
    if (agent === undefined) {
      throw new BadRequestException("This agent does not exist in the project.");
    }
    return agent.id;
  }

  private timezoneOf(value: string | undefined, fallback: string): string {
    const zone = value ?? fallback;
    if (!isTimeZone(zone)) {
      throw new BadRequestException("Unknown time zone.");
    }
    return zone;
  }

  private nextSync(schedule: ScheduleTrigger | null, timezone: string, enabled: boolean): Date | null {
    return schedule === null || !enabled ? null : nextScheduleRun(schedule, timezone, new Date(), null);
  }

  async create(membership: WorkspaceMembership, projectId: string, request: CreateKnowledgeSourceRequest): Promise<KnowledgeSourceSaved> {
    await requireProject(this.db, membership.workspaceId, projectId);
    const connector = await this.registry.find(request.connectorId);
    if (connector === undefined) {
      throw new BadRequestException("This connector is not available. An instance admin has to approve it first.");
    }
    const [existing] = await this.db.select({ count: sql<number>`count(*)::int` }).from(knowledgeSourceConfigs).where(eq(knowledgeSourceConfigs.projectId, projectId));
    if ((existing?.count ?? 0) >= KNOWLEDGE_SOURCES_MAX_PER_PROJECT) {
      throw new ConflictException(`A project can have at most ${String(KNOWLEDGE_SOURCES_MAX_PER_PROJECT)} sources.`);
    }
    const secrets = nonEmpty(request.secrets);
    const { settings, pathKeys } = this.validate(connector.manifest, request.settings, secrets);
    const hostId = await this.checkHost(membership.workspaceId, request.hostId, pathKeys, membership.userId);
    const agentId = await this.checkAgent(projectId, request.extractionAgentId);
    const timezone = this.timezoneOf(request.timezone, SCHEDULE_DEFAULT_TIMEZONE);
    const schedule = request.schedule ?? null;
    if (request.webhookEnabled && !connector.manifest.webhook) {
      throw new BadRequestException("This connector does not support webhooks.");
    }
    const webhookToken = request.webhookEnabled ? newWebhookToken() : null;
    const limits = mergeLimits(DEFAULT_KNOWLEDGE_SOURCE_LIMITS, request.limits);
    const [row] = await this.db
      .insert(knowledgeSourceConfigs)
      .values({
        projectId,
        connectorId: connector.id,
        name: request.name,
        settings,
        secretsEncrypted: this.encryptSecrets(secrets),
        secretKeys: Object.keys(secrets),
        hostId,
        schedule,
        timezone,
        nextSyncAt: this.nextSync(schedule, timezone, request.enabled),
        enabled: request.enabled,
        networkMode: request.networkMode,
        maxDocumentsPerSync: limits.maxDocumentsPerSync,
        maxExtractionJobsPerDay: limits.maxExtractionJobsPerDay,
        maxCharsPerDay: limits.maxCharsPerDay,
        extractionAgentId: agentId,
        webhookTokenHash: webhookToken === null ? null : sha256(webhookToken),
        createdByUserId: membership.userId,
      })
      .returning();
    if (row === undefined) {
      throw new Error("Source not created.");
    }
    await this.changed(projectId, row.id);
    return { source: await this.get(membership, projectId, row.id), webhookToken };
  }

  async update(membership: WorkspaceMembership, projectId: string, sourceId: string, request: UpdateKnowledgeSourceRequest): Promise<KnowledgeSourceSaved> {
    const current = await this.row(membership.workspaceId, projectId, sourceId);
    const connector = await this.registry.find(current.connectorId);
    // A source of a revoked connector can still be renamed, switched off or deleted; its settings are not re-checked.
    const merged = new Map(Object.entries(this.decryptSecrets(current)));
    for (const [key, value] of Object.entries(request.secrets ?? {})) {
      if (value === null || value === "") {
        merged.delete(key);
      } else {
        merged.set(key, value);
      }
    }
    const secrets: SourceSecrets = Object.fromEntries(merged);
    const settingsChanged = request.settings !== undefined || request.secrets !== undefined;
    let settings = current.settings;
    let pathKeys: string[] = [];
    if (connector !== undefined) {
      const validated = this.validate(connector.manifest, request.settings ?? current.settings, secrets);
      settings = validated.settings;
      pathKeys = validated.pathKeys;
    } else if (settingsChanged) {
      throw new BadRequestException("The connector of this source is not available any more; its settings cannot be changed.");
    }
    const hostChanged = request.hostId !== undefined || (request.settings !== undefined && pathKeys.length > 0);
    const hostId = hostChanged ? await this.checkHost(membership.workspaceId, request.hostId === undefined ? current.hostId : request.hostId, pathKeys, membership.userId) : current.hostId;
    const agentId = request.extractionAgentId === undefined ? current.extractionAgentId : await this.checkAgent(projectId, request.extractionAgentId);
    const timezone = this.timezoneOf(request.timezone, current.timezone);
    const schedule = request.schedule === undefined ? current.schedule : request.schedule;
    const enabled = request.enabled ?? current.enabled;
    const timing = request.schedule !== undefined || request.timezone !== undefined || request.enabled !== undefined;
    let webhookToken: string | null = null;
    let webhookTokenHash = current.webhookTokenHash;
    if (request.webhookEnabled === true && current.webhookTokenHash === null) {
      if (connector !== undefined && !connector.manifest.webhook) {
        throw new BadRequestException("This connector does not support webhooks.");
      }
      webhookToken = newWebhookToken();
      webhookTokenHash = sha256(webhookToken);
    } else if (request.webhookEnabled === false) {
      webhookTokenHash = null;
    }
    const limits = mergeLimits({ maxDocumentsPerSync: current.maxDocumentsPerSync, maxExtractionJobsPerDay: current.maxExtractionJobsPerDay, maxCharsPerDay: current.maxCharsPerDay }, request.limits ?? {});
    await this.db
      .update(knowledgeSourceConfigs)
      .set({
        name: request.name ?? current.name,
        settings,
        secretsEncrypted: this.encryptSecrets(secrets),
        secretKeys: Object.keys(secrets),
        hostId,
        schedule,
        timezone,
        enabled,
        nextSyncAt: timing ? this.nextSync(schedule, timezone, enabled) : current.nextSyncAt,
        networkMode: request.networkMode ?? current.networkMode,
        maxDocumentsPerSync: limits.maxDocumentsPerSync,
        maxExtractionJobsPerDay: limits.maxExtractionJobsPerDay,
        maxCharsPerDay: limits.maxCharsPerDay,
        extractionAgentId: agentId,
        webhookTokenHash,
        // A changed connection (settings, secrets, host) starts from scratch: the old cursor may not fit.
        cursor: settingsChanged ? null : current.cursor,
        updatedAt: new Date(),
      })
      .where(eq(knowledgeSourceConfigs.id, sourceId));
    await this.changed(projectId, sourceId);
    return { source: await this.get(membership, projectId, sourceId), webhookToken };
  }

  /** A new webhook token (the old one stops working); shown once. */
  async regenerateWebhookToken(membership: WorkspaceMembership, projectId: string, sourceId: string): Promise<KnowledgeSourceSaved> {
    const current = await this.row(membership.workspaceId, projectId, sourceId);
    const connector = await this.registry.find(current.connectorId);
    if (connector !== undefined && !connector.manifest.webhook) {
      throw new BadRequestException("This connector does not support webhooks.");
    }
    const token = newWebhookToken();
    await this.db.update(knowledgeSourceConfigs).set({ webhookTokenHash: sha256(token), updatedAt: new Date() }).where(eq(knowledgeSourceConfigs.id, sourceId));
    await this.changed(projectId, sourceId);
    return { source: await this.get(membership, projectId, sourceId), webhookToken: token };
  }

  /** Deletes a source with its runs, documents and chunks (the knowledge entries it produced stay; their sources keep the reference). */
  async remove(membership: WorkspaceMembership, projectId: string, sourceId: string): Promise<void> {
    await this.row(membership.workspaceId, projectId, sourceId);
    await this.db.delete(knowledgeSourceConfigs).where(eq(knowledgeSourceConfigs.id, sourceId));
    await this.changed(projectId, null);
  }

  async changed(projectId: string, sourceId: string | null): Promise<void> {
    await this.pubsub.publish({ type: "knowledgeSourcesChanged", projectId, sourceId });
  }
}

/** Entries with a non-empty value. */
function nonEmpty(values: Readonly<Record<string, string>>): SourceSecrets {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ""));
}

function mergeLimits(base: KnowledgeSourceLimits, patch: { readonly [K in keyof KnowledgeSourceLimits]?: number | undefined }): KnowledgeSourceLimits {
  return {
    maxDocumentsPerSync: patch.maxDocumentsPerSync ?? base.maxDocumentsPerSync,
    maxExtractionJobsPerDay: patch.maxExtractionJobsPerDay ?? base.maxExtractionJobsPerDay,
    maxCharsPerDay: patch.maxCharsPerDay ?? base.maxCharsPerDay,
  };
}

export function runView(run: typeof knowledgeSyncRuns.$inferSelect, hostName: string | null, jobNumbers: ReadonlyMap<string, number>): KnowledgeSyncRun {
  return {
    id: run.id,
    sourceId: run.sourceId,
    trigger: run.trigger,
    mode: run.mode,
    status: run.status,
    hostId: run.hostId,
    hostName,
    startedAt: run.startedAt === null ? null : toIso(run.startedAt),
    finishedAt: run.finishedAt === null ? null : toIso(run.finishedAt),
    createdAt: toIso(run.createdAt),
    seen: run.seen,
    created: run.created,
    changed: run.changed,
    unchanged: run.unchanged,
    removed: run.removed,
    truncated: run.truncated,
    error: run.error,
    extractionJobId: run.extractionJobId,
    extractionJobNumber: run.extractionJobId === null ? null : (jobNumbers.get(run.extractionJobId) ?? null),
    extractionSkipped: run.extractionSkipped,
  };
}
