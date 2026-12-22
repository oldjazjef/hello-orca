import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { type ProjectReference, type ReferenceSheet } from "@orca/protocol";
import { createHash } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { knowledgeBases, knowledgeEdges, knowledgeEntries, knowledgeSources } from "../db/schema.js";
import { ReferenceChanges } from "../files/reference-changes.js";
import { ReferencesService } from "../files/references.service.js";
import { KnowledgeService, type NewKnowledgeEntry } from "./knowledge.service.js";

const SYSTEM = { kind: "system" } as const;

/**
 * Reference sheets become knowledge: one `content` entry per reference (source `reference`, ref = slug) and one
 * `decision` entry per decision of the sheet (ref = `<slug>#<hash of date and text>`), related to the reference entry
 * with `concerns`. The sheets stay the source of truth: the sync is idempotent (entries are found by their source) and
 * overwrites the title and text of its entries when the sheet changes. A reference that disappears marks its entries
 * `outdated`. The sync runs when a sheet is saved, on the first knowledge access of a project in this process, and
 * can be called again at any time.
 */
@Injectable()
export class KnowledgeReferencesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("KnowledgeReferences");
  private readonly synced = new Set<string>();
  private readonly running = new Map<string, Promise<void>>();
  private unsubscribe: (() => void) | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
    private readonly references: ReferencesService,
    private readonly changes: ReferenceChanges,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.changes.subscribe((projectId) => {
      this.sync(projectId).catch((error: unknown) => {
        this.logger.warn(`Sync of references of project ${projectId} failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    });
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
  }

  /** Syncs once per process (lazy backfill); later changes arrive through the change notifications. */
  async ensure(projectId: string): Promise<void> {
    if (!this.synced.has(projectId)) {
      await this.sync(projectId);
    }
  }

  /** Brings the project's reference entries in line with its sheets. Runs one at a time per project. */
  async sync(projectId: string): Promise<void> {
    const previous = this.running.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.run(projectId));
    this.running.set(projectId, next);
    try {
      await next;
    } finally {
      if (this.running.get(projectId) === next) {
        this.running.delete(projectId);
      }
    }
  }

  /**
   * A reference got another folder name or other paths in its decisions (files moved in Files): its entries keep their
   * identity and history, only their source refs follow. Runs in the caller's transaction, before the next sync.
   */
  async moveRefs(tx: Transaction, projectId: string, moved: readonly { readonly from: MovedSheet; readonly to: MovedSheet }[]): Promise<void> {
    const refs = new Map<string, string>();
    for (const { from, to } of moved) {
      refs.set(from.slug, to.slug);
      from.sheet.decisions.forEach((decision, index) => {
        const next = to.sheet.decisions[index];
        if (next !== undefined) {
          refs.set(decisionRef(from.slug, decision.at, decision.decision), decisionRef(to.slug, next.at, next.decision));
        }
      });
    }
    const changed = [...refs].filter(([from, to]) => from !== to);
    if (changed.length === 0) {
      return;
    }
    const rows = await tx
      .select({ id: knowledgeSources.id, ref: knowledgeSources.ref })
      .from(knowledgeSources)
      .innerJoin(knowledgeEntries, eq(knowledgeEntries.id, knowledgeSources.entryId))
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .where(and(eq(knowledgeBases.projectId, projectId), eq(knowledgeSources.kind, "reference"), inArray(knowledgeSources.ref, changed.map(([from]) => from))));
    for (const row of rows) {
      await tx.update(knowledgeSources).set({ ref: refs.get(row.ref) ?? row.ref }).where(eq(knowledgeSources.id, row.id));
    }
  }

  private async run(projectId: string): Promise<void> {
    const base = await this.knowledge.baseFor("project", projectId);
    const references = (await this.references.list(projectId)).filter((reference): reference is ProjectReference & { sheet: ReferenceSheet } => reference.sheet !== null);
    const wanted = new Set<string>();
    let changed = false;
    for (const reference of references) {
      const contentRef = reference.slug;
      wanted.add(contentRef);
      const contentId = await this.upsert(base.id, contentRef, { kind: "content", title: reference.sheet.name, body: contentText(reference.sheet), tags: ["reference", reference.sheet.kind] }, "Synced from the reference sheet.");
      changed = changed || contentId.changed;
      for (const decision of reference.sheet.decisions) {
        const ref = decisionRef(reference.slug, decision.at, decision.decision);
        wanted.add(ref);
        const result = await this.upsert(
          base.id,
          ref,
          {
            kind: "decision",
            title: decision.decision.slice(0, 200),
            body: [decision.decision, decision.reason === "" ? "" : `Reason: ${decision.reason}`, `Decided${decision.by === "" ? "" : ` by ${decision.by}`} on ${decision.at}.`].filter((line) => line !== "").join("\n\n"),
            tags: ["reference", reference.slug],
            relatesTo: { id: contentId.id, kind: "concerns" },
          },
          "Synced from the reference sheet.",
        );
        changed = changed || result.changed;
      }
    }
    changed = (await this.retireMissing(base.id, wanted)) || changed;
    this.synced.add(projectId);
    if (changed) {
      await this.knowledge.changed(projectId);
    }
  }

  /** Creates or updates the entry of a source ref; returns its ID and whether anything changed. */
  private async upsert(
    baseId: string,
    ref: string,
    input: { readonly kind: NewKnowledgeEntry["kind"]; readonly title: string; readonly body: string; readonly tags: readonly string[]; readonly relatesTo?: { readonly id: string; readonly kind: "concerns" } },
    note: string,
  ): Promise<{ id: string; changed: boolean }> {
    const [existing] = await this.db
      .select({ id: knowledgeEntries.id, title: knowledgeEntries.title, body: knowledgeEntries.body, status: knowledgeEntries.status })
      .from(knowledgeEntries)
      .innerJoin(knowledgeSources, eq(knowledgeSources.entryId, knowledgeEntries.id))
      .where(and(eq(knowledgeEntries.baseId, baseId), eq(knowledgeSources.kind, "reference"), eq(knowledgeSources.ref, ref), ne(knowledgeEntries.status, "superseded")))
      .limit(1);
    if (existing === undefined) {
      const id = await this.db.transaction(async (tx) => {
        const created = await this.knowledge.insertEntry(
          tx,
          baseId,
          SYSTEM,
          { kind: input.kind, title: input.title, body: input.body, tags: input.tags, status: "approved", sources: [{ kind: "reference", ref }], relations: input.relatesTo === undefined ? [] : [{ toId: input.relatesTo.id, kind: input.relatesTo.kind }] },
          note,
        );
        return created.id;
      });
      return { id, changed: true };
    }
    if (input.relatesTo !== undefined) {
      await this.db.insert(knowledgeEdges).values({ fromId: existing.id, toId: input.relatesTo.id, kind: input.relatesTo.kind }).onConflictDoNothing();
    }
    const revive = existing.status === "outdated";
    if (existing.title === input.title && existing.body === input.body && !revive) {
      return { id: existing.id, changed: false };
    }
    await this.db.transaction(async (tx) => {
      await tx.update(knowledgeEntries).set({ title: input.title, body: input.body, ...(revive ? { status: "approved" as const } : {}), updatedAt: new Date() }).where(eq(knowledgeEntries.id, existing.id));
      await this.knowledge.addHistory(tx, existing.id, SYSTEM, revive ? "status_changed" : "edited", note, { changed: ["title", "body"], before: { title: existing.title, body: existing.body }, ...(revive ? { from: existing.status, to: "approved" } : {}) });
    });
    return { id: existing.id, changed: true };
  }

  /** Entries of references that no longer exist (or decisions that were removed) become `outdated`. */
  private async retireMissing(baseId: string, wanted: ReadonlySet<string>): Promise<boolean> {
    const rows = await this.db
      .select({ id: knowledgeEntries.id, ref: knowledgeSources.ref, status: knowledgeEntries.status })
      .from(knowledgeEntries)
      .innerJoin(knowledgeSources, eq(knowledgeSources.entryId, knowledgeEntries.id))
      .where(and(eq(knowledgeEntries.baseId, baseId), eq(knowledgeSources.kind, "reference"), inArray(knowledgeEntries.status, ["approved", "proposed"])));
    const gone = rows.filter((row) => !wanted.has(row.ref));
    for (const row of gone) {
      await this.db.transaction(async (tx) => {
        await tx.update(knowledgeEntries).set({ status: "outdated", updatedAt: new Date() }).where(eq(knowledgeEntries.id, row.id));
        await this.knowledge.addHistory(tx, row.id, SYSTEM, "status_changed", "The reference or decision no longer exists.", { from: row.status, to: "outdated" });
      });
    }
    return gone.length > 0;
  }
}

/** A reference sheet with its folder name, before or after a move. */
export interface MovedSheet {
  readonly slug: string;
  readonly sheet: Pick<ReferenceSheet, "decisions">;
}

/** Stable ref of a decision: the reference, plus a hash of its date and text (so renaming the sheet does not matter). */
export function decisionRef(slug: string, at: string, decision: string): string {
  return `${slug}#${createHash("sha256").update(`${at}|${decision}`).digest("hex").slice(0, 12)}`;
}

/** The text of a reference sheet as a knowledge entry body. */
export function contentText(sheet: ReferenceSheet): string {
  const parts: string[] = [];
  if (sheet.description !== "") {
    parts.push(sheet.description);
  }
  if (sheet.context !== "") {
    parts.push(sheet.context);
  }
  if (sheet.traits.length > 0) {
    parts.push(`Fixed rules:\n${sheet.traits.map((rule) => `- ${rule}`).join("\n")}`);
  }
  if (sheet.palette.length > 0) {
    parts.push(`Palette: ${sheet.palette.join(", ")}`);
  }
  return parts.join("\n\n");
}
