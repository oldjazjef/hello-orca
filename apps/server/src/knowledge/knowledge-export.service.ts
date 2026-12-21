import { Readable } from "node:stream";
import { Inject, Injectable, StreamableFile } from "@nestjs/common";
import { and, asc, inArray, type SQL } from "drizzle-orm";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { knowledgeEdges, knowledgeEntries, knowledgeSources } from "../db/schema.js";
import { zipStream } from "../files/zip-stream.js";
import { buildVault, vaultName, type VaultEntry } from "./knowledge-vault.js";
import { KnowledgeService } from "./knowledge.service.js";

/** More entries than a ZIP without ZIP64 holds comfortably. */
const EXPORT_MAX = 20_000;

/** The knowledge as an Obsidian vault in a ZIP (without rejected entries; proposed ones only on request). */
@Injectable()
export class KnowledgeExportService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
  ) {}

  async export(where: SQL | undefined, title: string, includeProposed: boolean, now: Date = new Date()): Promise<StreamableFile> {
    const statuses = ["approved", "outdated", "superseded", ...(includeProposed ? ["proposed" as const] : [])] as const;
    const records = await this.knowledge.recordsAsOf(and(where, inArray(knowledgeEntries.status, [...statuses])), now);
    const ids = records.slice(0, EXPORT_MAX).map((record) => record.entry.id);
    const sources =
      ids.length === 0
        ? []
        : await this.db.select().from(knowledgeSources).where(inArray(knowledgeSources.entryId, ids)).orderBy(asc(knowledgeSources.createdAt), asc(knowledgeSources.id));
    const edges =
      ids.length === 0
        ? []
        : await this.db
            .select({ from: knowledgeEdges.fromId, to: knowledgeEdges.toId, kind: knowledgeEdges.kind })
            .from(knowledgeEdges)
            .where(and(inArray(knowledgeEdges.fromId, ids), inArray(knowledgeEdges.toId, ids)));
    const entries: VaultEntry[] = records.slice(0, EXPORT_MAX).map(({ entry, scope }) => ({
      ...entry,
      scope,
      validFrom: entry.validFrom === null ? null : toIso(entry.validFrom),
      validUntil: entry.validUntil === null ? null : toIso(entry.validUntil),
      createdAt: toIso(entry.createdAt),
      updatedAt: toIso(entry.updatedAt),
      sources: sources.filter((source) => source.entryId === entry.id),
    }));
    const files = buildVault(entries, edges, title, now);
    const stream = zipStream(files.map((file) => ({ path: file.path, modifiedAt: file.modifiedAt, open: () => Readable.from([Buffer.from(file.content, "utf8")]) })));
    const name = `${vaultName(title).replace(/[^A-Za-z0-9._ -]/g, "_")}.zip`;
    return new StreamableFile(Readable.from(stream), { type: "application/zip", disposition: `attachment; filename="${name}"` });
  }
}
