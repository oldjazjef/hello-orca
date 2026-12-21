import { BadRequestException, Inject, Injectable, Logger, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { type EmbeddingSettings, effectiveBaseUrl, type UpdateEmbeddingSettingsRequest } from "@orca/protocol";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { DATABASE, type Database } from "../db/database.module.js";
import { knowledgeEmbeddingSettings, knowledgeEntries, modelProviders, workspaces } from "../db/schema.js";
import { ModelProvidersService } from "../providers/model-providers.service.js";
import { knowledgeEmbeddings } from "./knowledge-embeddings-table.js";

/** Only OpenAI-compatible endpoints (OpenAI, Ollama, vLLM, LiteLLM …) offer `/embeddings`. */
const EMBEDDING_KINDS = ["openai", "openai_compatible"] as const;
const BATCH = 32;
const INDEX_INTERVAL_MS = 30_000;
const QUERY_TIMEOUT_MS = 5_000;
const INDEX_TIMEOUT_MS = 30_000;
/** Characters of an entry that are embedded (title first). */
const TEXT_MAX = 6000;

const EmbeddingResponse = z.object({ data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()).min(1) })) });

export type VectorState = EmbeddingSettings["vector"];

/** What a search needs to compare vectors. */
export interface QueryEmbedding {
  readonly model: string;
  readonly vector: number[];
}

interface Target {
  readonly providerId: string;
  readonly model: string;
  readonly key: string;
  readonly baseUrl: string;
  readonly apiKey: string | undefined;
}

/** Entries that are embedded: everything not rejected, except `no_external` ones (their text is not sent to a provider). */
const EMBEDDABLE = and(ne(knowledgeEntries.status, "rejected"), ne(knowledgeEntries.confidentiality, "no_external"));
const contentHash = sql<string>`md5(${knowledgeEntries.title} || chr(10) || ${knowledgeEntries.body})`;

/**
 * Semantic search: if the database offers the `vector` extension and an instance admin chose a model provider with an
 * `/embeddings` endpoint, entries are embedded in the background and the search fuses vector hits with full-text hits.
 * Otherwise (and on every error) search is full-text only, exactly as before.
 */
@Injectable()
export class KnowledgeEmbeddingsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger("KnowledgeEmbeddings");
  private timer: NodeJS.Timeout | undefined;
  private ready = false;
  private indexing = false;
  private lastError: string | null = null;
  /** Replaced by tests. */
  fetchImpl: typeof fetch = (...args) => fetch(...args);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly providers: ModelProvidersService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.indexPending().catch((error: unknown) => {
        this.logger.warn(`Indexing failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, INDEX_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** State of the extension; `installable` becomes `ready` with `enable()`. */
  async vectorState(): Promise<VectorState> {
    const rows = await this.db.execute(sql`select
      exists(select 1 from pg_available_extensions where name = 'vector') as available,
      to_regclass('knowledge_embeddings') is not null as created`);
    const row = z.object({ available: z.boolean(), created: z.boolean() }).parse(rows[0]);
    if (!row.available) {
      return "unavailable";
    }
    return row.created ? "ready" : "installable";
  }

  /** Enables the extension and creates the table if the database offers it (needs the right to create extensions). */
  private async enable(): Promise<boolean> {
    if (this.ready) {
      return true;
    }
    const state = await this.vectorState();
    if (state === "unavailable") {
      return false;
    }
    if (state === "installable") {
      try {
        await this.db.execute(sql`create extension if not exists vector`);
        await this.db.execute(sql`create table if not exists knowledge_embeddings (
          entry_id uuid primary key references knowledge_entries(id) on delete cascade,
          model text not null,
          content_hash text not null,
          embedding vector not null,
          updated_at timestamptz not null default now())`);
      } catch (error: unknown) {
        this.lastError = `The vector extension could not be enabled: ${error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error)}`;
        this.logger.warn(this.lastError);
        return false;
      }
    }
    this.ready = true;
    return true;
  }

  private async target(): Promise<Target | undefined> {
    const [row] = await this.db.select().from(knowledgeEmbeddingSettings).limit(1);
    if (row?.providerId == null || row.model === "") {
      return undefined;
    }
    const [provider] = await this.db.select().from(modelProviders).where(eq(modelProviders.id, row.providerId)).limit(1);
    if (provider === undefined || effectiveBaseUrl(provider) !== row.baseUrl) {
      this.lastError = "The provider's address changed since it was chosen; choose it again to confirm.";
      return undefined;
    }
    const job = await this.providers.jobProvider(row.providerId);
    if (job === undefined) {
      return undefined;
    }
    return { providerId: row.providerId, model: row.model, key: `${row.providerId}:${row.model}`, baseUrl: row.baseUrl, apiKey: job.apiKey };
  }

  private async embed(target: Pick<Target, "model" | "baseUrl" | "apiKey">, input: readonly string[], timeoutMs: number): Promise<number[][]> {
    const response = await this.fetchImpl(`${target.baseUrl}/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(target.apiKey === undefined ? {} : { authorization: `Bearer ${target.apiKey}` }) },
      body: JSON.stringify({ model: target.model, input }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    if (!response.ok) {
      throw new Error(`The embeddings endpoint answered with HTTP ${String(response.status)}.`);
    }
    const parsed = EmbeddingResponse.safeParse(await response.json());
    if (!parsed.success || parsed.data.data.length !== input.length) {
      throw new Error("The embeddings endpoint answered in an unexpected format.");
    }
    return [...parsed.data.data].sort((a, b) => a.index - b.index).map((item) => item.embedding);
  }

  /** The query as a vector, or `undefined` when semantic search is off or does not work right now. */
  async queryEmbedding(query: string): Promise<QueryEmbedding | undefined> {
    try {
      const target = await this.target();
      if (target === undefined || !(await this.enable())) {
        return undefined;
      }
      const [vector] = await this.embed(target, [query], QUERY_TIMEOUT_MS);
      this.lastError = null;
      return vector === undefined ? undefined : { model: target.key, vector };
    } catch (error: unknown) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Search without vectors: ${this.lastError}`);
      return undefined;
    }
  }

  /** Embeds entries that are new or changed, batch by batch; returns how many were written. */
  async indexPending(batches = 4): Promise<number> {
    if (this.indexing) {
      return 0;
    }
    this.indexing = true;
    try {
      const target = await this.target();
      if (target === undefined || !(await this.enable())) {
        return 0;
      }
      let written = 0;
      for (let batch = 0; batch < batches; batch += 1) {
        const rows = await this.db
          .select({ id: knowledgeEntries.id, title: knowledgeEntries.title, body: knowledgeEntries.body, hash: contentHash })
          .from(knowledgeEntries)
          .leftJoin(knowledgeEmbeddings, eq(knowledgeEmbeddings.entryId, knowledgeEntries.id))
          .where(and(EMBEDDABLE, sql`(${knowledgeEmbeddings.entryId} is null or ${knowledgeEmbeddings.model} <> ${target.key} or ${knowledgeEmbeddings.contentHash} <> ${contentHash})`))
          .orderBy(asc(knowledgeEntries.updatedAt))
          .limit(BATCH);
        if (rows.length === 0) {
          break;
        }
        const vectors = await this.embed(target, rows.map((row) => `${row.title}\n${row.body}`.slice(0, TEXT_MAX)), INDEX_TIMEOUT_MS);
        for (const [index, row] of rows.entries()) {
          const embedding = vectors[index];
          if (embedding === undefined) {
            continue;
          }
          const values = { model: target.key, contentHash: row.hash, embedding, updatedAt: new Date() };
          await this.db
            .insert(knowledgeEmbeddings)
            .values({ entryId: row.id, ...values })
            .onConflictDoUpdate({ target: knowledgeEmbeddings.entryId, set: values });
          written += 1;
        }
        this.lastError = null;
      }
      return written;
    } catch (error: unknown) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.indexing = false;
    }
  }

  // ------------------------------------------------------------------ Administration

  async settings(): Promise<EmbeddingSettings> {
    const [row] = await this.db.select().from(knowledgeEmbeddingSettings).limit(1);
    const vector = await this.vectorState();
    const providers = await this.db
      .select({ id: modelProviders.id, name: modelProviders.name, kind: modelProviders.kind, baseUrl: modelProviders.baseUrl, workspaceName: workspaces.name })
      .from(modelProviders)
      .innerJoin(workspaces, eq(workspaces.id, modelProviders.workspaceId))
      .where(inArray(modelProviders.kind, [...EMBEDDING_KINDS]))
      .orderBy(asc(workspaces.name), asc(modelProviders.name));
    const [counted] = await this.db.select({ total: sql<number>`count(*)::int` }).from(knowledgeEntries).where(EMBEDDABLE);
    let indexed = 0;
    if (vector === "ready" && row?.providerId != null) {
      const [done] = await this.db
        .select({ indexed: sql<number>`count(*)::int` })
        .from(knowledgeEntries)
        .innerJoin(knowledgeEmbeddings, eq(knowledgeEmbeddings.entryId, knowledgeEntries.id))
        .where(and(EMBEDDABLE, eq(knowledgeEmbeddings.model, `${row.providerId}:${row.model}`), eq(knowledgeEmbeddings.contentHash, contentHash)));
      indexed = done?.indexed ?? 0;
    }
    return {
      vector,
      providerId: row?.providerId ?? null,
      model: row?.model ?? "",
      providers: providers.map((provider) => ({ id: provider.id, name: provider.name, workspaceName: provider.workspaceName, baseUrl: effectiveBaseUrl(provider) })),
      indexed,
      total: counted?.total ?? 0,
      lastError: this.lastError,
    };
  }

  /** Chooses (or switches off) the provider; a new choice is tried out with one request first. */
  async update(request: UpdateEmbeddingSettingsRequest): Promise<EmbeddingSettings> {
    let values: { providerId: string | null; model: string; baseUrl: string; updatedAt: Date } = { providerId: null, model: "", baseUrl: "", updatedAt: new Date() };
    if (request.providerId !== null) {
      if (!(await this.enable())) {
        throw new BadRequestException("This database has no vector extension (pgvector), so semantic search is not available.");
      }
      const [provider] = await this.db.select().from(modelProviders).where(and(eq(modelProviders.id, request.providerId), inArray(modelProviders.kind, [...EMBEDDING_KINDS]))).limit(1);
      if (provider === undefined) {
        throw new BadRequestException("Choose a model provider with an OpenAI-compatible endpoint.");
      }
      const job = await this.providers.jobProvider(provider.id);
      const baseUrl = effectiveBaseUrl(provider);
      try {
        await this.embed({ model: request.model, baseUrl, apiKey: job?.apiKey }, ["hello-orca"], INDEX_TIMEOUT_MS);
      } catch (error: unknown) {
        throw new BadRequestException(`The embeddings endpoint does not work: ${error instanceof Error ? error.message : String(error)}`);
      }
      values = { providerId: provider.id, model: request.model, baseUrl, updatedAt: new Date() };
    }
    await this.db.insert(knowledgeEmbeddingSettings).values({ id: true, ...values }).onConflictDoUpdate({ target: knowledgeEmbeddingSettings.id, set: values });
    this.lastError = null;
    if (request.providerId !== null) {
      void this.indexPending().catch(() => undefined);
    }
    return this.settings();
  }
}
