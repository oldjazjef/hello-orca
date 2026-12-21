import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  CONNECTOR_DOCUMENT_BATCH_MAX,
  chunkDocument,
  type ConnectorDocument,
  type ConnectorDocumentBatchResponse,
  connectorNetwork,
  type ConnectorRunFinish,
  type ConnectorRunStatusMessage,
  type KnowledgeSourceTestResponse,
  type KnowledgeWebhookResponse,
  HOST_CONNECTORS_CAPABILITY,
  planExtraction,
  type RunConnectorMessage,
  type SyncTrigger,
  utcDay,
  WEBHOOK_DEBOUNCE_MS,
  type ConnectorRunMode,
  nextScheduleRun,
} from "@orca/protocol";
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import {
  hosts,
  type KnowledgeSourceConfigRow,
  type KnowledgeSyncRunRow,
  knowledgeDocumentChunks,
  knowledgeDocuments,
  knowledgeSourceConfigs,
  knowledgeSyncRuns,
  runners,
} from "../db/schema.js";
import { KnowledgeJobStarter } from "../knowledge/knowledge-job-starter.service.js";
import { documentRef, documentState } from "../knowledge/knowledge-documents.service.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { extractionInstruction } from "./connector-extraction.js";
import { ConnectorRegistryService } from "./connector-registry.service.js";
import { ConnectorSourcesService } from "./connector-sources.service.js";
import { PENDING_DOCUMENT } from "./connector-sql.js";
import { documentHash, webhookTokenMatches } from "./connector-util.js";

/** Hosts the container needs to install an approved external package, in addition to what the connector itself reaches. */
const INSTALL_HOSTS: Readonly<Record<"npm" | "github", readonly string[]>> = {
  npm: ["registry.npmjs.org"],
  github: ["github.com", "codeload.github.com", "registry.npmjs.org"],
};

/** An external connector's network also allows the hosts for its installation (never more than the allowlist; `open` stays open). */
export function withInstallHosts(network: RunConnectorMessage["network"], origin: "builtin" | "npm" | "github"): RunConnectorMessage["network"] {
  if (origin === "builtin" || network.mode === "open") {
    return network;
  }
  const install = INSTALL_HOSTS[origin];
  return { mode: "allowlist", allow: [...new Set([...(network.mode === "allowlist" ? network.allow : []), ...install])].sort() };
}

/** A run that no host picked up within this time fails. */
export const RUN_QUEUE_TIMEOUT_MS = 5 * 60 * 1000;
/** Longest a sync may run on the host. */
export const RUN_TIMEOUT_MS = 20 * 60 * 1000;
/** The connection test waits this long for the host. */
export const TEST_TIMEOUT_MS = 60 * 1000;
/** Ticker extractions of one source are at least this far apart. */
const EXTRACTION_COOLDOWN_MS = 30 * 60 * 1000;
const ACTIVE = ["queued", "running"] as const;

/**
 * Runs of connectors: choosing a host, the message to the host, taking over the documents the host uploads (hash comparison,
 * chunks, removals), finishing a run and starting the extraction job under the cost brake of the source.
 */
@Injectable()
export class ConnectorSyncService {
  private readonly logger = new Logger("ConnectorSync");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly registry: ConnectorRegistryService,
    private readonly sources: ConnectorSourcesService,
    private readonly starter: KnowledgeJobStarter,
  ) {}

  // ------------------------------------------------------------------ Starting

  /** The host a run goes to; throws a clear error if there is none ("host too old" included). */
  private async pickHost(source: KnowledgeSourceConfigRow): Promise<string> {
    if (source.hostId !== null) {
      const [host] = await this.db.select().from(hosts).where(eq(hosts.id, source.hostId)).limit(1);
      if (host?.revokedAt !== null) {
        throw new BadRequestException("The host chosen for this source no longer exists. Choose another host.");
      }
      if (host.status !== "online") {
        throw new BadRequestException(`The host "${host.name}" is not online.`);
      }
      if (!host.capabilities.some((capability) => capability.name === HOST_CONNECTORS_CAPABILITY)) {
        throw new BadRequestException(`The host "${host.name}" is too old to run connectors. Update orca-host.`);
      }
      return host.id;
    }
    const candidates = await this.db
      .selectDistinct({ host: hosts })
      .from(runners)
      .innerJoin(hosts, eq(hosts.id, runners.hostId))
      .where(and(eq(runners.projectId, source.projectId), isNull(hosts.revokedAt), eq(hosts.status, "online")));
    if (candidates.length === 0) {
      throw new BadRequestException("No host of this project is online. Start a host that has a runner for the project, or choose a host for the source.");
    }
    const capable = candidates.filter((candidate) => candidate.host.capabilities.some((capability) => capability.name === HOST_CONNECTORS_CAPABILITY));
    const chosen = capable.sort((a, b) => (b.host.lastSeenAt?.getTime() ?? 0) - (a.host.lastSeenAt?.getTime() ?? 0))[0];
    if (chosen === undefined) {
      throw new BadRequestException("The online hosts of this project are too old to run connectors. Update orca-host.");
    }
    return chosen.host.id;
  }

  /** Starts a run (queued; the host gets the message through the pub/sub). 409 if a run of the source is active. */
  async start(source: KnowledgeSourceConfigRow, options: { readonly trigger: SyncTrigger; readonly mode: ConnectorRunMode; readonly userId: string | null }): Promise<KnowledgeSyncRunRow> {
    if (await this.hasActiveRun(source.id)) {
      throw new ConflictException("A sync of this source is already running.");
    }
    if ((await this.registry.find(source.connectorId)) === undefined) {
      throw new BadRequestException("The connector of this source is not available (an instance admin revoked it).");
    }
    const hostId = await this.pickHost(source);
    const [run] = await this.db
      .insert(knowledgeSyncRuns)
      .values({ sourceId: source.id, projectId: source.projectId, trigger: options.trigger, mode: options.mode, hostId, requestedByUserId: options.userId, cursorBefore: options.mode === "sync" ? source.cursor : null })
      .returning();
    if (run === undefined) {
      throw new Error("Run not created.");
    }
    if (options.mode === "sync") {
      await this.db.update(knowledgeSourceConfigs).set({ syncsTotal: sql`${knowledgeSourceConfigs.syncsTotal} + 1` }).where(eq(knowledgeSourceConfigs.id, source.id));
    }
    await this.pubsub.publish({ type: "hostRunConnector", hostId, runId: run.id });
    await this.sources.changed(source.projectId, source.id);
    return run;
  }

  /** Like `start`, but a failure becomes a failed run in the history (for schedules and webhooks that have nobody to answer). */
  async startOrRecord(source: KnowledgeSourceConfigRow, trigger: SyncTrigger, userId: string | null): Promise<KnowledgeSyncRunRow | undefined> {
    try {
      return await this.start(source, { trigger, mode: "sync", userId });
    } catch (error: unknown) {
      if (error instanceof ConflictException) {
        return undefined;
      }
      const message = error instanceof Error ? error.message : String(error);
      await this.db.insert(knowledgeSyncRuns).values({ sourceId: source.id, projectId: source.projectId, trigger, mode: "sync", status: "failed", error: message.slice(0, 2000), finishedAt: new Date() });
      await this.sources.changed(source.projectId, source.id);
      return undefined;
    }
  }

  private async hasActiveRun(sourceId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: knowledgeSyncRuns.id })
      .from(knowledgeSyncRuns)
      .where(and(eq(knowledgeSyncRuns.sourceId, sourceId), inArray(knowledgeSyncRuns.status, [...ACTIVE])))
      .limit(1);
    return row !== undefined;
  }

  /** Quick connection test: one `list` run with one document on the host; waits for the result. */
  async test(source: KnowledgeSourceConfigRow, userId: string): Promise<KnowledgeSourceTestResponse> {
    const run = await this.start(source, { trigger: "test", mode: "test", userId });
    const deadline = Date.now() + TEST_TIMEOUT_MS;
    for (;;) {
      const [current] = await this.db.select().from(knowledgeSyncRuns).where(eq(knowledgeSyncRuns.id, run.id)).limit(1);
      if (current !== undefined && current.status !== "queued" && current.status !== "running") {
        return { ok: current.status === "succeeded", error: current.error, sampleTitle: current.sampleTitle, runId: run.id };
      }
      if (Date.now() >= deadline) {
        await this.finishRun(run.id, "failed", { error: "The host did not answer in time." });
        return { ok: false, error: "The host did not answer in time.", sampleTitle: null, runId: run.id };
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
    }
  }

  /** Cancels an active run (the host is told to stop the container). */
  async cancel(sourceId: string, runId: string): Promise<void> {
    const [run] = await this.db.select().from(knowledgeSyncRuns).where(and(eq(knowledgeSyncRuns.id, runId), eq(knowledgeSyncRuns.sourceId, sourceId))).limit(1);
    if (run === undefined) {
      throw new NotFoundException("Run not found.");
    }
    if (run.status !== "queued" && run.status !== "running") {
      return;
    }
    await this.finishRun(run.id, "cancelled", { error: "Cancelled." });
    if (run.hostId !== null) {
      await this.pubsub.publish({ type: "hostCancelConnectorRun", hostId: run.hostId, runId: run.id });
    }
  }

  // ------------------------------------------------------------------ Webhook

  /** A webhook call: the token is compared in constant time; calls within the debounce time (or during a run) become one later sync. */
  async webhook(sourceId: string, token: string | undefined): Promise<KnowledgeWebhookResponse> {
    const [source] = await this.db.select().from(knowledgeSourceConfigs).where(eq(knowledgeSourceConfigs.id, sourceId)).limit(1);
    // The same answer for an unknown source, a source without webhook and a wrong token.
    if (source === undefined || token === undefined || !webhookTokenMatches(source.webhookTokenHash, token) || !source.enabled) {
      throw new UnauthorizedException("Invalid webhook token.");
    }
    const now = new Date();
    const recent = source.webhookLastAt !== null && now.getTime() - source.webhookLastAt.getTime() < WEBHOOK_DEBOUNCE_MS;
    if (recent || (await this.hasActiveRun(source.id))) {
      // Remember the change: the ticker starts one sync after the debounce time.
      const later = new Date((source.webhookLastAt ?? now).getTime() + WEBHOOK_DEBOUNCE_MS);
      await this.db
        .update(knowledgeSourceConfigs)
        .set({ nextSyncAt: source.nextSyncAt === null || source.nextSyncAt > later ? later : source.nextSyncAt })
        .where(eq(knowledgeSourceConfigs.id, source.id));
      return { status: "debounced", runId: null };
    }
    await this.db.update(knowledgeSourceConfigs).set({ webhookLastAt: now }).where(eq(knowledgeSourceConfigs.id, source.id));
    const run = await this.startOrRecord(source, "webhook", null);
    return run === undefined ? { status: "debounced", runId: null } : { status: "started", runId: run.id };
  }

  // ------------------------------------------------------------------ Host side

  /** The message for a run that waits for this host; `undefined` if the run is no longer waiting. */
  async runMessage(hostId: string, runId: string): Promise<RunConnectorMessage | undefined> {
    const [row] = await this.db
      .select({ run: knowledgeSyncRuns, source: knowledgeSourceConfigs })
      .from(knowledgeSyncRuns)
      .innerJoin(knowledgeSourceConfigs, eq(knowledgeSourceConfigs.id, knowledgeSyncRuns.sourceId))
      .where(and(eq(knowledgeSyncRuns.id, runId), eq(knowledgeSyncRuns.hostId, hostId), eq(knowledgeSyncRuns.status, "queued")))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    const connector = await this.registry.find(row.source.connectorId);
    if (connector === undefined) {
      await this.finishRun(runId, "failed", { error: "The connector is not available (an instance admin revoked it)." });
      return undefined;
    }
    await this.db.update(knowledgeSyncRuns).set({ dispatchedAt: new Date() }).where(eq(knowledgeSyncRuns.id, runId));
    const test = row.run.mode === "test";
    const packageOrigin = connector.origin;
    return {
      type: "runConnector",
      runId,
      projectId: row.source.projectId,
      sourceId: row.source.id,
      connector: { id: connector.id, name: connector.manifest.name, version: connector.version, package: this.registry.packageOf(connector) },
      mode: row.run.mode,
      settings: row.source.settings,
      secrets: this.sources.decryptSecrets(row.source),
      pathKeys: connector.manifest.settings.filter((field) => field.kind === "path" && row.source.settings[field.key] !== undefined).map((field) => field.key),
      cursor: test ? null : row.run.cursorBefore,
      limit: test ? 1 : row.source.maxDocumentsPerSync,
      network: withInstallHosts(connectorNetwork(connector.manifest, row.source.settings, row.source.networkMode), packageOrigin),
      timeoutMs: test ? TEST_TIMEOUT_MS : RUN_TIMEOUT_MS,
    };
  }

  /** Messages for the runs that still wait for a host that just connected. */
  async pendingMessages(hostId: string): Promise<RunConnectorMessage[]> {
    const rows = await this.db
      .select({ id: knowledgeSyncRuns.id })
      .from(knowledgeSyncRuns)
      .where(and(eq(knowledgeSyncRuns.hostId, hostId), eq(knowledgeSyncRuns.status, "queued")))
      .orderBy(asc(knowledgeSyncRuns.createdAt));
    const messages: RunConnectorMessage[] = [];
    for (const row of rows) {
      const message = await this.runMessage(hostId, row.id);
      if (message !== undefined) {
        messages.push(message);
      }
    }
    return messages;
  }

  /** The host reports that the run started or could not start. */
  async onRunStatus(hostId: string, message: ConnectorRunStatusMessage): Promise<void> {
    const run = await this.ownedRun(hostId, message.runId);
    if (run === undefined) {
      return;
    }
    if (message.status === "failed") {
      await this.finishRun(run.id, "failed", { error: message.error ?? "The host could not start the connector." });
      return;
    }
    if (run.status === "queued") {
      await this.db.update(knowledgeSyncRuns).set({ status: "running", startedAt: new Date() }).where(and(eq(knowledgeSyncRuns.id, run.id), eq(knowledgeSyncRuns.status, "queued")));
      await this.sources.changed(run.projectId, run.sourceId);
    }
  }

  private async ownedRun(hostId: string, runId: string): Promise<KnowledgeSyncRunRow | undefined> {
    const [run] = await this.db.select().from(knowledgeSyncRuns).where(and(eq(knowledgeSyncRuns.id, runId), eq(knowledgeSyncRuns.hostId, hostId))).limit(1);
    return run;
  }

  /** Takes over a batch of documents of a run. */
  async ingest(hostId: string, runId: string, documents: readonly ConnectorDocument[]): Promise<ConnectorDocumentBatchResponse> {
    const run = await this.ownedRun(hostId, runId);
    if (run === undefined) {
      throw new NotFoundException("Run not found.");
    }
    if (run.status !== "queued" && run.status !== "running") {
      return { accepted: 0, stop: true };
    }
    if (documents.length > CONNECTOR_DOCUMENT_BATCH_MAX) {
      throw new BadRequestException("Too many documents in one batch.");
    }
    const [source] = await this.db.select().from(knowledgeSourceConfigs).where(eq(knowledgeSourceConfigs.id, run.sourceId)).limit(1);
    if (source === undefined) {
      return { accepted: 0, stop: true };
    }
    if (run.mode === "test") {
      return { accepted: 0, stop: true };
    }
    const room = Math.max(0, source.maxDocumentsPerSync - run.seen);
    const taken = documents.slice(0, room);
    const counts = await this.db.transaction((tx) => this.store(tx, run, source, taken));
    const seen = run.seen + taken.length;
    const stop = seen >= source.maxDocumentsPerSync;
    await this.db
      .update(knowledgeSyncRuns)
      .set({
        status: "running",
        startedAt: run.startedAt ?? new Date(),
        seen: sql`${knowledgeSyncRuns.seen} + ${taken.length}`,
        created: sql`${knowledgeSyncRuns.created} + ${counts.created}`,
        changed: sql`${knowledgeSyncRuns.changed} + ${counts.changed}`,
        unchanged: sql`${knowledgeSyncRuns.unchanged} + ${counts.unchanged}`,
        removed: sql`${knowledgeSyncRuns.removed} + ${counts.removed}`,
        truncated: stop && taken.length < documents.length ? true : run.truncated,
      })
      .where(eq(knowledgeSyncRuns.id, run.id));
    return { accepted: taken.length, stop };
  }

  private async store(tx: Transaction, run: KnowledgeSyncRunRow, source: KnowledgeSourceConfigRow, documents: readonly ConnectorDocument[]): Promise<{ created: number; changed: number; unchanged: number; removed: number }> {
    const counts = { created: 0, changed: 0, unchanged: 0, removed: 0 };
    if (documents.length === 0) {
      return counts;
    }
    const existing = new Map(
      (await tx.select().from(knowledgeDocuments).where(and(eq(knowledgeDocuments.sourceId, source.id), inArray(knowledgeDocuments.externalId, documents.map((document) => document.externalId))))).map((row) => [row.externalId, row]),
    );
    const now = new Date();
    for (const document of documents) {
      const row = existing.get(document.externalId);
      if (document.deleted) {
        if (row?.deletedAt === null) {
          await tx.update(knowledgeDocuments).set({ deletedAt: now, lastSeenRunId: run.id }).where(eq(knowledgeDocuments.id, row.id));
          counts.removed += 1;
        }
        continue;
      }
      const hash = documentHash(document);
      const sourceUpdatedAt = document.updatedAt === null ? null : new Date(document.updatedAt);
      if (row === undefined) {
        const [created] = await tx
          .insert(knowledgeDocuments)
          .values({
            sourceId: source.id,
            projectId: source.projectId,
            externalId: document.externalId,
            title: document.title,
            url: document.url,
            mime: document.mime,
            sourceUpdatedAt,
            content: document.content,
            contentHash: hash,
            metadata: document.metadata,
            chars: document.content.length,
            lastSeenRunId: run.id,
          })
          .onConflictDoNothing()
          .returning({ id: knowledgeDocuments.id });
        if (created !== undefined) {
          await this.replaceChunks(tx, created.id, source, document);
          counts.created += 1;
        }
        continue;
      }
      if (row.contentHash === hash && row.deletedAt === null) {
        await tx.update(knowledgeDocuments).set({ lastSeenAt: now, lastSeenRunId: run.id }).where(eq(knowledgeDocuments.id, row.id));
        counts.unchanged += 1;
        continue;
      }
      await tx
        .update(knowledgeDocuments)
        .set({
          title: document.title,
          url: document.url,
          mime: document.mime,
          sourceUpdatedAt,
          content: document.content,
          contentHash: hash,
          metadata: document.metadata,
          chars: document.content.length,
          version: row.version + 1,
          changedAt: now,
          lastSeenAt: now,
          lastSeenRunId: run.id,
          deletedAt: null,
        })
        .where(eq(knowledgeDocuments.id, row.id));
      await this.replaceChunks(tx, row.id, source, document);
      counts.changed += 1;
    }
    return counts;
  }

  private async replaceChunks(tx: Transaction, documentId: string, source: KnowledgeSourceConfigRow, document: ConnectorDocument): Promise<void> {
    await tx.delete(knowledgeDocumentChunks).where(eq(knowledgeDocumentChunks.documentId, documentId));
    const chunks = chunkDocument(document.content);
    if (chunks.length === 0) {
      return;
    }
    await tx.insert(knowledgeDocumentChunks).values(chunks.map((text, idx) => ({ documentId, sourceId: source.id, projectId: source.projectId, idx, text })));
  }

  /** The host reports the end of a run. Idempotent: a finished run stays as it is. */
  async finish(hostId: string, runId: string, body: ConnectorRunFinish): Promise<void> {
    const run = await this.ownedRun(hostId, runId);
    if (run === undefined) {
      throw new NotFoundException("Run not found.");
    }
    if (run.status !== "queued" && run.status !== "running") {
      return;
    }
    await this.finishRun(run.id, body.status, { error: body.error, cursor: body.cursor, complete: body.complete, sampleTitle: body.sampleTitle });
  }

  /** Ends a run: removals and cursor of a successful sync, then the extraction. */
  private async finishRun(runId: string, status: "succeeded" | "failed" | "cancelled", details: { readonly error?: string | undefined; readonly cursor?: string | null | undefined; readonly complete?: boolean | undefined; readonly sampleTitle?: string | undefined }): Promise<void> {
    const [run] = await this.db.select().from(knowledgeSyncRuns).where(eq(knowledgeSyncRuns.id, runId)).limit(1);
    if (run === undefined || (run.status !== "queued" && run.status !== "running")) {
      return;
    }
    const [source] = await this.db.select().from(knowledgeSourceConfigs).where(eq(knowledgeSourceConfigs.id, run.sourceId)).limit(1);
    let removed = 0;
    const sync = run.mode === "sync" && status === "succeeded" && source !== undefined;
    const complete = sync && details.complete === true && !run.truncated;
    if (sync && complete) {
      const gone = await this.db
        .update(knowledgeDocuments)
        .set({ deletedAt: new Date() })
        .where(and(eq(knowledgeDocuments.sourceId, run.sourceId), isNull(knowledgeDocuments.deletedAt), or(isNull(knowledgeDocuments.lastSeenRunId), sql`${knowledgeDocuments.lastSeenRunId} <> ${run.id}`)))
        .returning({ id: knowledgeDocuments.id });
      removed = gone.length;
    }
    const cursor = sync && details.cursor !== undefined && details.cursor !== null ? details.cursor : null;
    if (cursor !== null) {
      await this.db.update(knowledgeSourceConfigs).set({ cursor }).where(eq(knowledgeSourceConfigs.id, run.sourceId));
    }
    // The first caller wins: a late `finish` of a cancelled or timed-out run changes nothing.
    const [updated] = await this.db
      .update(knowledgeSyncRuns)
      .set({
        status,
        finishedAt: new Date(),
        cursorAfter: cursor,
        complete,
        removed: sql`${knowledgeSyncRuns.removed} + ${removed}`,
        error: status === "succeeded" ? null : (details.error ?? "The sync failed.").slice(0, 2000),
        sampleTitle: details.sampleTitle ?? null,
      })
      .where(and(eq(knowledgeSyncRuns.id, runId), inArray(knowledgeSyncRuns.status, [...ACTIVE])))
      .returning({ id: knowledgeSyncRuns.id });
    if (updated === undefined) {
      return;
    }
    if (sync) {
      try {
        const outcome = await this.extract(source);
        await this.db.update(knowledgeSyncRuns).set({ extractionJobId: outcome.jobId, extractionSkipped: outcome.skipped }).where(eq(knowledgeSyncRuns.id, run.id));
      } catch (error: unknown) {
        this.logger.warn(`Extraction for source ${source.id} could not start: ${error instanceof Error ? error.message : String(error)}`);
        await this.db.update(knowledgeSyncRuns).set({ extractionSkipped: `error: ${error instanceof Error ? error.message : "unknown"}`.slice(0, 300) }).where(eq(knowledgeSyncRuns.id, run.id));
      }
    }
    await this.sources.changed(run.projectId, run.sourceId);
  }

  // ------------------------------------------------------------------ Extraction (cost brake)

  /** Pending documents of a source, oldest first. */
  private pending(sourceId: string): Promise<{ id: string; chars: number }[]> {
    return this.db
      .select({ id: knowledgeDocuments.id, chars: knowledgeDocuments.chars })
      .from(knowledgeDocuments)
      .where(and(eq(knowledgeDocuments.sourceId, sourceId), PENDING_DOCUMENT))
      .orderBy(asc(knowledgeDocuments.changedAt), asc(knowledgeDocuments.id))
      .limit(500);
  }

  /**
   * Starts an extraction job for the pending documents as far as the cost brake allows (jobs and characters per day, at most 40
   * documents per job). Returns the job and why nothing (or not everything) was started.
   */
  async extract(source: KnowledgeSourceConfigRow): Promise<{ jobId: string | null; skipped: string | null }> {
    const pending = await this.pending(source.id);
    const plan = planExtraction(
      new Date(),
      { day: source.counterDay, extractionJobsToday: source.extractionJobsToday, charsToday: source.charsToday },
      { maxDocumentsPerSync: source.maxDocumentsPerSync, maxExtractionJobsPerDay: source.maxExtractionJobsPerDay, maxCharsPerDay: source.maxCharsPerDay },
      pending,
    );
    if (plan.selected.length === 0) {
      return { jobId: null, skipped: plan.skipped === "no_documents" ? null : plan.skipped };
    }
    const rows = await this.db.select().from(knowledgeDocuments).where(inArray(knowledgeDocuments.id, [...plan.selected]));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const documents = plan.selected.flatMap((id) => {
      const row = byId.get(id);
      return row === undefined ? [] : [row];
    });
    const started = await this.starter.start({
      projectId: source.projectId,
      instruction: extractionInstruction(
        source.name,
        documents.map((row) => ({ id: row.id, title: row.title, ref: documentRef(row), state: documentState(row), chars: row.chars, requirementHint: row.metadata.requirementHint })),
      ),
      label: "Document extraction",
      userId: source.createdByUserId,
      startedBy: `the knowledge source "${source.name}"`,
      agentId: source.extractionAgentId,
    });
    await this.db.transaction(async (tx) => {
      for (const row of documents) {
        await tx.update(knowledgeDocuments).set({ extractionJobId: started.jobId, extractedHash: row.contentHash, extractedAt: new Date() }).where(eq(knowledgeDocuments.id, row.id));
      }
      await tx
        .update(knowledgeSourceConfigs)
        .set({ counterDay: plan.counters.day, extractionJobsToday: plan.counters.extractionJobsToday, charsToday: plan.counters.charsToday, extractionJobsTotal: sql`${knowledgeSourceConfigs.extractionJobsTotal} + 1` })
        .where(eq(knowledgeSourceConfigs.id, source.id));
    });
    return { jobId: started.jobId, skipped: plan.skipped };
  }

  // ------------------------------------------------------------------ Ticker

  /** One pass: due syncs, extractions that wait for the cost brake, stuck runs. */
  async tick(now: Date = new Date()): Promise<void> {
    await this.sweep(now);
    const due = await this.db
      .select()
      .from(knowledgeSourceConfigs)
      .where(and(eq(knowledgeSourceConfigs.enabled, true), lte(knowledgeSourceConfigs.nextSyncAt, now)))
      .orderBy(asc(knowledgeSourceConfigs.nextSyncAt))
      .limit(20);
    for (const source of due) {
      const next = source.schedule === null ? null : nextScheduleRun(source.schedule, source.timezone, now, null);
      await this.db.update(knowledgeSourceConfigs).set({ nextSyncAt: next }).where(eq(knowledgeSourceConfigs.id, source.id));
      await this.startOrRecord(source, "schedule", null);
    }
    await this.extractWaiting(now);
  }

  /** Sources whose pending documents waited for a new day or a failed job: try the extraction again (at most every 30 minutes). */
  private async extractWaiting(now: Date): Promise<void> {
    const today = utcDay(now);
    const candidates = await this.db
      .select({ source: knowledgeSourceConfigs, lastExtracted: sql<Date | null>`(select max(extracted_at) from knowledge_documents d where d.source_id = ${knowledgeSourceConfigs.id})` })
      .from(knowledgeSourceConfigs)
      .where(
        and(
          eq(knowledgeSourceConfigs.enabled, true),
          sql`${knowledgeSourceConfigs.maxExtractionJobsPerDay} > 0`,
          or(sql`${knowledgeSourceConfigs.counterDay} <> ${today}`, sql`${knowledgeSourceConfigs.extractionJobsToday} < ${knowledgeSourceConfigs.maxExtractionJobsPerDay}`),
          sql`exists (select 1 from knowledge_documents where source_id = ${knowledgeSourceConfigs.id} and ${PENDING_DOCUMENT})`,
          sql`not exists (select 1 from knowledge_sync_runs r where r.source_id = ${knowledgeSourceConfigs.id} and r.status in ('queued', 'running'))`,
        ),
      )
      .limit(10);
    for (const candidate of candidates) {
      const last = candidate.lastExtracted === null ? undefined : new Date(candidate.lastExtracted);
      if (last !== undefined && now.getTime() - last.getTime() < EXTRACTION_COOLDOWN_MS) {
        continue;
      }
      try {
        await this.extract(candidate.source);
      } catch (error: unknown) {
        this.logger.warn(`Extraction for source ${candidate.source.id} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** Fails runs that no host picked up or that ran too long. */
  async sweep(now: Date): Promise<void> {
    const queued = new Date(now.getTime() - RUN_QUEUE_TIMEOUT_MS);
    const running = new Date(now.getTime() - RUN_TIMEOUT_MS - 60_000);
    const stuck = await this.db
      .select({ id: knowledgeSyncRuns.id, status: knowledgeSyncRuns.status, hostId: knowledgeSyncRuns.hostId })
      .from(knowledgeSyncRuns)
      .where(or(and(eq(knowledgeSyncRuns.status, "queued"), lte(knowledgeSyncRuns.createdAt, queued)), and(eq(knowledgeSyncRuns.status, "running"), lte(knowledgeSyncRuns.startedAt, running))));
    for (const run of stuck) {
      await this.finishRun(run.id, "failed", { error: run.status === "queued" ? "The host did not pick up the run (it may be offline)." : "The sync took too long and was stopped." });
      if (run.status === "running" && run.hostId !== null) {
        await this.pubsub.publish({ type: "hostCancelConnectorRun", hostId: run.hostId, runId: run.id });
      }
    }
  }

  /** Newest runs of a host's sources that are active (for tests and diagnostics). */
  async activeRuns(sourceId: string): Promise<KnowledgeSyncRunRow[]> {
    return this.db.select().from(knowledgeSyncRuns).where(and(eq(knowledgeSyncRuns.sourceId, sourceId), inArray(knowledgeSyncRuns.status, [...ACTIVE]))).orderBy(desc(knowledgeSyncRuns.createdAt));
  }
}
