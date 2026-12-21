import { Inject, Injectable } from "@nestjs/common";
import { KNOWLEDGE_STALE_DAYS_DEFAULT, type KnowledgeHealth, type KnowledgeHealthCounts } from "@orca/protocol";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module.js";
import { knowledgeBases, knowledgeEdges, knowledgeEntries, knowledgeHealthSnapshots, knowledgeSources, projects } from "../db/schema.js";
import { findContradictions, findGaps, type GraphEntry, type GraphLink, isStale } from "./knowledge-graph.js";
import { healthComponents, healthScore } from "./knowledge-health.js";

/** Days of history a response carries. */
const HISTORY_DAYS = 180;

/** Whose knowledge is measured: a project's own base, or a workspace's base together with all its projects' bases. */
export interface HealthTarget {
  readonly workspaceId: string;
  readonly projectId: string | null;
}

/** The health score of a project or workspace, with one stored value per day it was looked at. */
@Injectable()
export class KnowledgeHealthService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async health(target: HealthTarget, now: Date = new Date()): Promise<KnowledgeHealth> {
    const counts = await this.counts(target, now);
    const score = healthScore(counts);
    const day = now.toISOString().slice(0, 10);
    const mine = and(
      eq(knowledgeHealthSnapshots.workspaceId, target.workspaceId),
      target.projectId === null ? isNull(knowledgeHealthSnapshots.projectId) : eq(knowledgeHealthSnapshots.projectId, target.projectId),
    );
    // Today's value follows the latest look; earlier days stay as they were.
    await this.db
      .insert(knowledgeHealthSnapshots)
      .values({ workspaceId: target.workspaceId, projectId: target.projectId, day, score, counts })
      .onConflictDoUpdate(
        target.projectId === null
          ? { target: [knowledgeHealthSnapshots.workspaceId, knowledgeHealthSnapshots.day], targetWhere: sql`${knowledgeHealthSnapshots.projectId} IS NULL`, set: { score, counts } }
          : { target: [knowledgeHealthSnapshots.projectId, knowledgeHealthSnapshots.day], targetWhere: sql`${knowledgeHealthSnapshots.projectId} IS NOT NULL`, set: { score, counts } },
      );
    const history = await this.db.select({ day: knowledgeHealthSnapshots.day, score: knowledgeHealthSnapshots.score }).from(knowledgeHealthSnapshots).where(mine).orderBy(desc(knowledgeHealthSnapshots.day)).limit(HISTORY_DAYS);
    return { score, counts, components: healthComponents(counts), history: history.reverse() };
  }

  private async counts(target: HealthTarget, now: Date): Promise<KnowledgeHealthCounts> {
    const bases =
      target.projectId !== null
        ? eq(knowledgeBases.projectId, target.projectId)
        : or(eq(knowledgeBases.workspaceId, target.workspaceId), eq(projects.workspaceId, target.workspaceId));
    const rows = await this.db
      .select({
        id: knowledgeEntries.id,
        kind: knowledgeEntries.kind,
        status: knowledgeEntries.status,
        title: knowledgeEntries.title,
        tags: knowledgeEntries.tags,
        bodyLength: sql<number>`length(btrim(${knowledgeEntries.body}))`,
        projectId: knowledgeBases.projectId,
        updatedAt: knowledgeEntries.updatedAt,
        flaggedAt: knowledgeEntries.flaggedAt,
      })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .leftJoin(projects, eq(projects.id, knowledgeBases.projectId))
      .where(and(bases, inArray(knowledgeEntries.status, ["proposed", "approved", "outdated"])))
      .orderBy(asc(knowledgeEntries.id));
    const ids = rows.map((row) => row.id);
    // Relations between the measured entries (as in the graph of a base).
    const links: GraphLink[] =
      ids.length === 0
        ? []
        : await this.db
            .select({ id: knowledgeEdges.id, from: knowledgeEdges.fromId, to: knowledgeEdges.toId, kind: knowledgeEdges.kind })
            .from(knowledgeEdges)
            .where(and(inArray(knowledgeEdges.fromId, ids), inArray(knowledgeEdges.toId, ids)));
    const entries: GraphEntry[] = rows;
    const live = new Set(rows.filter((row) => row.status !== "outdated").map((row) => row.id));
    const requirements = rows.filter((row) => row.kind === "requirement" && live.has(row.id)).map((row) => row.id);
    const delivered =
      requirements.length === 0
        ? []
        : await this.db
            .select({ entryId: knowledgeSources.entryId })
            .from(knowledgeSources)
            .where(and(inArray(knowledgeSources.entryId, requirements), inArray(knowledgeSources.kind, ["job", "pull_request", "test"])));
    const covered = new Set(delivered.map((row) => row.entryId));
    for (const link of links) {
      if (link.kind === "implements") {
        covered.add(link.to);
      }
    }
    return {
      entries: rows.length,
      approved: rows.filter((row) => row.status === "approved").length,
      proposed: rows.filter((row) => row.status === "proposed").length,
      outdated: rows.filter((row) => row.status === "outdated" || (row.status === "approved" && row.flaggedAt !== null)).length,
      contradictions: findContradictions(links).length,
      stale: rows.filter((row) => isStale(row, now, KNOWLEDGE_STALE_DAYS_DEFAULT)).length,
      gaps: new Set(findGaps(entries, links).map((gap) => gap.entryId)).size,
      requirements: requirements.length,
      coveredRequirements: requirements.filter((id) => covered.has(id)).length,
    };
  }
}
