import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type KnowledgeDocumentDetail,
  type KnowledgeDocumentListResponse,
  type KnowledgeDocumentReadInput,
  type KnowledgeDocumentsInput,
  type KnowledgeDocumentState,
  type KnowledgeDocumentSummary,
  type KnowledgeFlagInput,
  KNOWLEDGE_DOCUMENT_READ_MAX,
  type ListKnowledgeDocumentsQuery,
} from "@orca/protocol";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type KnowledgeDocumentRow, knowledgeBases, knowledgeDocumentChunks, knowledgeDocuments, knowledgeEdges, knowledgeEntries, knowledgeSourceConfigs } from "../db/schema.js";
import type { KnowledgeToolJob, KnowledgeToolOutcome } from "./knowledge-agent.service.js";
import { KnowledgeService } from "./knowledge.service.js";

/** State of a stored document: removed in the source, never extracted, changed since its extraction, or extracted. */
export function documentState(row: Pick<KnowledgeDocumentRow, "deletedAt" | "extractedHash" | "contentHash">): KnowledgeDocumentState {
  if (row.deletedAt !== null) {
    return "removed";
  }
  if (row.extractedHash === null) {
    return "new";
  }
  return row.extractedHash === row.contentHash ? "extracted" : "changed";
}

/** The `sourceRef` an entry cites for a document. */
export function documentRef(document: Pick<KnowledgeDocumentRow, "sourceId" | "externalId">): string {
  return `${document.sourceId}:${document.externalId}`;
}

/** Splits `sourceId:externalId`; `undefined` if it does not start with a source ID. */
export function parseDocumentRef(ref: string): { readonly sourceId: string; readonly externalId: string } | undefined {
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(.+)$/is.exec(ref);
  const sourceId = match?.[1];
  const externalId = match?.[2];
  return sourceId === undefined || externalId === undefined ? undefined : { sourceId: sourceId.toLowerCase(), externalId };
}

/**
 * Stored documents of the connector sources: list and full-text search for the UI, and the agents' tools
 * `knowledge_documents`, `knowledge_document_read` and `knowledge_flag`. Documents belong to one project and are never
 * visible to other projects (the base stays closed).
 */
@Injectable()
export class KnowledgeDocumentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
  ) {}

  private summary(row: KnowledgeDocumentRow, sourceName: string, snippet: string | null): KnowledgeDocumentSummary {
    return {
      id: row.id,
      sourceId: row.sourceId,
      sourceName,
      externalId: row.externalId,
      title: row.title,
      url: row.url,
      mime: row.mime,
      sourceUpdatedAt: row.sourceUpdatedAt === null ? null : toIso(row.sourceUpdatedAt),
      changedAt: toIso(row.changedAt),
      chars: row.chars,
      state: documentState(row),
      snippet,
    };
  }

  private stateCondition(state: KnowledgeDocumentState | undefined): SQL | undefined {
    switch (state) {
      case undefined:
        return undefined;
      case "removed":
        return isNotNull(knowledgeDocuments.deletedAt);
      case "new":
        return and(isNull(knowledgeDocuments.deletedAt), isNull(knowledgeDocuments.extractedHash));
      case "changed":
        return and(isNull(knowledgeDocuments.deletedAt), isNotNull(knowledgeDocuments.extractedHash), sql`${knowledgeDocuments.extractedHash} <> ${knowledgeDocuments.contentHash}`);
      case "extracted":
        return and(isNull(knowledgeDocuments.deletedAt), sql`${knowledgeDocuments.extractedHash} = ${knowledgeDocuments.contentHash}`);
    }
  }

  /** Documents of a project (list or full-text search over title and passages). */
  async list(projectId: string, query: ListKnowledgeDocumentsQuery): Promise<KnowledgeDocumentListResponse> {
    const snippets = new Map<string, string>();
    let search: SQL | undefined;
    if (query.q !== undefined && query.q !== "") {
      const hits = await this.db
        .select({
          documentId: knowledgeDocumentChunks.documentId,
          snippet: sql<string>`ts_headline('simple', ${knowledgeDocumentChunks.text}, websearch_to_tsquery('simple', ${query.q}), 'MaxFragments=1,MaxWords=35,MinWords=12')`,
          rank: sql<number>`ts_rank(${knowledgeDocumentChunks.search}, websearch_to_tsquery('simple', ${query.q}))`,
        })
        .from(knowledgeDocumentChunks)
        .where(and(eq(knowledgeDocumentChunks.projectId, projectId), sql`${knowledgeDocumentChunks.search} @@ websearch_to_tsquery('simple', ${query.q})`))
        .orderBy(desc(sql`ts_rank(${knowledgeDocumentChunks.search}, websearch_to_tsquery('simple', ${query.q}))`))
        .limit(500);
      for (const hit of hits) {
        if (!snippets.has(hit.documentId)) {
          snippets.set(hit.documentId, hit.snippet.replace(/<\/?b>/g, ""));
        }
      }
      const ids = [...snippets.keys()];
      search = ids.length === 0 ? sql`${knowledgeDocuments.title} ilike ${`%${query.q.replace(/[\\%_]/g, "\\$&")}%`}` : sql`(${inArray(knowledgeDocuments.id, ids)} or ${knowledgeDocuments.title} ilike ${`%${query.q.replace(/[\\%_]/g, "\\$&")}%`})`;
    }
    const where = and(eq(knowledgeDocuments.projectId, projectId), query.sourceId === undefined ? undefined : eq(knowledgeDocuments.sourceId, query.sourceId), this.stateCondition(query.state), search);
    const [total] = await this.db.select({ count: sql<number>`count(*)::int` }).from(knowledgeDocuments).where(where);
    const rows = await this.db
      .select({ document: knowledgeDocuments, sourceName: knowledgeSourceConfigs.name })
      .from(knowledgeDocuments)
      .innerJoin(knowledgeSourceConfigs, eq(knowledgeSourceConfigs.id, knowledgeDocuments.sourceId))
      .where(where)
      .orderBy(desc(knowledgeDocuments.changedAt), asc(knowledgeDocuments.id))
      .limit(query.limit)
      .offset(query.offset);
    return { documents: rows.map((row) => this.summary(row.document, row.sourceName, snippets.get(row.document.id) ?? null)), total: total?.count ?? 0, limit: query.limit, offset: query.offset };
  }

  /** One document with its text (for the UI). */
  async get(projectId: string, documentId: string): Promise<KnowledgeDocumentDetail> {
    const [row] = await this.db
      .select({ document: knowledgeDocuments, sourceName: knowledgeSourceConfigs.name })
      .from(knowledgeDocuments)
      .innerJoin(knowledgeSourceConfigs, eq(knowledgeSourceConfigs.id, knowledgeDocuments.sourceId))
      .where(and(eq(knowledgeDocuments.id, documentId), eq(knowledgeDocuments.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Document not found.");
    }
    const [chunks] = await this.db.select({ count: sql<number>`count(*)::int` }).from(knowledgeDocumentChunks).where(eq(knowledgeDocumentChunks.documentId, documentId));
    return {
      ...this.summary(row.document, row.sourceName, null),
      content: row.document.content,
      metadata: row.document.metadata,
      chunkCount: chunks?.count ?? 0,
      extractedAt: row.document.extractedAt === null ? null : toIso(row.document.extractedAt),
    };
  }

  /** A document of the project by `sourceId:externalId` (for proposals that cite it). */
  async byRef(projectId: string, ref: string): Promise<KnowledgeDocumentRow | undefined> {
    const parsed = parseDocumentRef(ref);
    if (parsed === undefined) {
      return undefined;
    }
    const [row] = await this.db
      .select()
      .from(knowledgeDocuments)
      .where(and(eq(knowledgeDocuments.projectId, projectId), eq(knowledgeDocuments.sourceId, parsed.sourceId), eq(knowledgeDocuments.externalId, parsed.externalId)))
      .limit(1);
    return row;
  }

  // ------------------------------------------------------------------ Agent tools

  /** `knowledge_documents`: without `since` the documents assigned to this job, otherwise what changed after the time. */
  async agentList(job: KnowledgeToolJob, input: KnowledgeDocumentsInput): Promise<KnowledgeToolOutcome> {
    const where = and(
      eq(knowledgeDocuments.projectId, job.projectId),
      isNull(knowledgeDocuments.deletedAt),
      input.sourceId === undefined ? undefined : eq(knowledgeDocuments.sourceId, input.sourceId),
      input.since === undefined ? eq(knowledgeDocuments.extractionJobId, job.id) : gt(knowledgeDocuments.changedAt, new Date(input.since)),
    );
    const rows = await this.db
      .select({ document: knowledgeDocuments, sourceName: knowledgeSourceConfigs.name })
      .from(knowledgeDocuments)
      .innerJoin(knowledgeSourceConfigs, eq(knowledgeSourceConfigs.id, knowledgeDocuments.sourceId))
      .where(where)
      .orderBy(asc(knowledgeDocuments.changedAt), asc(knowledgeDocuments.id))
      .limit(input.limit);
    return {
      ok: true,
      result: {
        tool: "knowledge_documents",
        documents: rows.map((row) => ({
          id: row.document.id,
          sourceId: row.document.sourceId,
          sourceName: row.sourceName,
          externalId: row.document.externalId,
          title: row.document.title,
          url: row.document.url,
          state: documentState(row.document),
          chars: row.document.chars,
          changedAt: toIso(row.document.changedAt),
          requirementHint: row.document.metadata.requirementHint,
        })),
      },
    };
  }

  /** `knowledge_document_read`: the text in parts of at most `KNOWLEDGE_DOCUMENT_READ_MAX` characters. */
  async agentRead(job: KnowledgeToolJob, input: KnowledgeDocumentReadInput): Promise<KnowledgeToolOutcome> {
    const [row] = await this.db
      .select()
      .from(knowledgeDocuments)
      .where(and(eq(knowledgeDocuments.id, input.id), eq(knowledgeDocuments.projectId, job.projectId)))
      .limit(1);
    if (row === undefined) {
      return { ok: false, error: "There is no document with this ID in this project." };
    }
    const text = row.content.slice(input.offset, input.offset + KNOWLEDGE_DOCUMENT_READ_MAX);
    const end = input.offset + text.length;
    return {
      ok: true,
      result: {
        tool: "knowledge_document_read",
        id: row.id,
        sourceId: row.sourceId,
        ref: documentRef(row),
        title: row.title,
        url: row.url,
        mime: row.mime,
        text,
        totalChars: row.content.length,
        nextOffset: end < row.content.length ? end : null,
        links: row.metadata.links.slice(0, 100),
        labels: row.metadata.labels,
        requirementHint: row.metadata.requirementHint,
        extra: row.metadata.extra,
      },
    };
  }

  /**
   * `knowledge_flag` (knowledge maintenance): marks an approved entry of the project as probably outdated, with a reason, and
   * optionally links the proposed replacement with a `supersedes` relation. Nothing is deleted; a human decides. Runs in the
   * caller's transaction.
   */
  async flag(tx: Transaction, job: KnowledgeToolJob, input: KnowledgeFlagInput): Promise<KnowledgeToolOutcome> {
    const [row] = await tx
      .select({ id: knowledgeEntries.id, status: knowledgeEntries.status })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .where(and(eq(knowledgeEntries.id, input.entryId), eq(knowledgeBases.projectId, job.projectId)))
      .limit(1);
    if (row?.status !== "approved") {
      return { ok: false, error: "There is no approved knowledge entry with this ID in this project's own base." };
    }
    let linked = false;
    if (input.replacementId !== undefined) {
      const [replacement] = await tx
        .select({ id: knowledgeEntries.id })
        .from(knowledgeEntries)
        .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
        .where(and(eq(knowledgeEntries.id, input.replacementId), eq(knowledgeBases.projectId, job.projectId)))
        .limit(1);
      if (replacement === undefined || replacement.id === row.id) {
        return { ok: false, error: "replacementId: there is no other entry with this ID in this project's own base." };
      }
      await tx.insert(knowledgeEdges).values({ fromId: replacement.id, toId: row.id, kind: "supersedes" }).onConflictDoNothing();
      // The replacement may already have been proposed with `supersedes`: the relation exists either way.
      linked = true;
    }
    const actor = { kind: "agent", jobId: job.id, jobNumber: job.number } as const;
    const reason = input.reason.slice(0, 1000);
    await tx.update(knowledgeEntries).set({ flaggedReason: reason, flaggedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
    await this.knowledge.addHistory(tx, row.id, actor, "flagged", reason, { replacementId: input.replacementId ?? null });
    return { ok: true, result: { tool: "knowledge_flag", entryId: row.id, flagged: true, linkedReplacement: linked } };
  }
}
