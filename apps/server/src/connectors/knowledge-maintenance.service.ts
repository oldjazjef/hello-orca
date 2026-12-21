import { Inject, Injectable, Logger } from "@nestjs/common";
import { type KnowledgeMaintenanceRunResponse, type KnowledgeMaintenanceSettings, MAINTENANCE_INTERVAL_DAYS_DEFAULT, type UpdateKnowledgeMaintenanceRequest } from "@orca/protocol";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { requireProject } from "../common/project-lookup.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { jobs, knowledgeBases, knowledgeEntries, projectKnowledgeSettings } from "../db/schema.js";
import { KnowledgeJobStarter } from "../knowledge/knowledge-job-starter.service.js";
import { KnowledgeService } from "../knowledge/knowledge.service.js";
import { type MaintenanceCandidate, maintenanceInstruction } from "./connector-extraction.js";

/** At most this many entries per maintenance job (the rest follows in the next run). */
export const MAINTENANCE_CANDIDATES_MAX = 30;
const REPO_CANDIDATES_MAX = 15;
const Candidates = z.array(z.object({ id: z.uuid(), title: z.string(), kind: z.string(), reason: z.string() }));

/**
 * Knowledge maintenance ("Wissenspflege"): opt-in per project (default off, weekly when on). A job checks approved entries against
 * their sources: entries whose document changed or disappeared since the entry was last touched, and entries that cite a file of a
 * repository (oldest check first). The job flags what is outdated and proposes replacements; a human decides.
 */
@Injectable()
export class KnowledgeMaintenanceService {
  private readonly logger = new Logger("KnowledgeMaintenance");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly starter: KnowledgeJobStarter,
    private readonly knowledge: KnowledgeService,
  ) {}

  async get(workspaceId: string, projectId: string): Promise<KnowledgeMaintenanceSettings> {
    await requireProject(this.db, workspaceId, projectId);
    return this.settings(projectId);
  }

  private async settings(projectId: string): Promise<KnowledgeMaintenanceSettings> {
    const [row] = await this.db.select().from(projectKnowledgeSettings).where(eq(projectKnowledgeSettings.projectId, projectId)).limit(1);
    const [flagged] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(knowledgeEntries)
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, knowledgeEntries.baseId))
      .where(and(eq(knowledgeBases.projectId, projectId), eq(knowledgeEntries.status, "approved"), isNotNull(knowledgeEntries.flaggedAt)));
    let jobNumber: number | null = null;
    if (row?.maintenanceLastJobId !== undefined && row.maintenanceLastJobId !== null) {
      const [job] = await this.db.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, row.maintenanceLastJobId)).limit(1);
      jobNumber = job?.number ?? null;
    }
    return {
      enabled: row?.maintenanceEnabled ?? false,
      intervalDays: row?.maintenanceIntervalDays ?? MAINTENANCE_INTERVAL_DAYS_DEFAULT,
      lastRunAt: row?.maintenanceLastRunAt === undefined || row.maintenanceLastRunAt === null ? null : toIso(row.maintenanceLastRunAt),
      lastJobId: row?.maintenanceLastJobId ?? null,
      lastJobNumber: jobNumber,
      flaggedCount: flagged?.count ?? 0,
    };
  }

  async update(workspaceId: string, projectId: string, userId: string, request: UpdateKnowledgeMaintenanceRequest): Promise<KnowledgeMaintenanceSettings> {
    await requireProject(this.db, workspaceId, projectId);
    const values = {
      ...(request.enabled === undefined ? {} : { maintenanceEnabled: request.enabled }),
      ...(request.intervalDays === undefined ? {} : { maintenanceIntervalDays: request.intervalDays }),
      ...(request.enabled === true ? { maintenanceUserId: userId } : {}),
    };
    await this.db
      .insert(projectKnowledgeSettings)
      .values({ projectId, ...values })
      .onConflictDoUpdate({ target: projectKnowledgeSettings.projectId, set: { ...values, updatedAt: new Date() } });
    await this.knowledge.changed(projectId);
    return this.settings(projectId);
  }

  /** The entries to check now, with the reason. */
  async candidates(projectId: string, intervalDays: number): Promise<MaintenanceCandidate[]> {
    const fromDocuments = await this.db.execute(sql`
      select distinct on (e.id) e.id, e.title, e.kind::text as kind,
        case when d.deleted_at is not null then 'its source document was removed' else 'its source document "' || d.title || '" changed' end as reason
      from knowledge_entries e
      join knowledge_bases b on b.id = e.base_id and b.project_id = ${projectId}
      join knowledge_sources s on s.entry_id = e.id and s.kind = 'document'
      join knowledge_documents d on d.project_id = ${projectId} and (d.source_id::text || ':' || d.external_id) = s.ref
      where e.status = 'approved' and e.flagged_at is null and (e.valid_until is null or e.valid_until > now())
        and coalesce(d.deleted_at, d.changed_at) > greatest(e.updated_at, coalesce(e.maintenance_checked_at, e.updated_at))
      order by e.id
      limit ${MAINTENANCE_CANDIDATES_MAX}`);
    const documentCandidates = Candidates.parse([...fromDocuments]);
    const room = Math.min(REPO_CANDIDATES_MAX, MAINTENANCE_CANDIDATES_MAX - documentCandidates.length);
    const fromRepos =
      room <= 0
        ? []
        : Candidates.parse([
            ...(await this.db.execute(sql`
              select e.id, e.title, e.kind::text as kind, 'cites a file of a repository; check that it still holds' as reason
              from knowledge_entries e
              join knowledge_bases b on b.id = e.base_id and b.project_id = ${projectId}
              where e.status = 'approved' and e.flagged_at is null and (e.valid_until is null or e.valid_until > now())
                and exists (select 1 from knowledge_sources s where s.entry_id = e.id and s.kind = 'repo_file')
                and (e.maintenance_checked_at is null or e.maintenance_checked_at < now() - make_interval(days => ${intervalDays}))
                and e.id not in (${sql.join(documentCandidates.length === 0 ? [sql`'00000000-0000-0000-0000-000000000000'::uuid`] : documentCandidates.map((candidate) => sql`${candidate.id}::uuid`), sql`, `)})
              order by e.maintenance_checked_at asc nulls first, e.updated_at asc
              limit ${room}`)),
          ]);
    return [...documentCandidates, ...fromRepos];
  }

  /** Runs the maintenance now. Without candidates no job (and no cost) is started. */
  async run(projectId: string, userId: string | null, startedBy: string): Promise<KnowledgeMaintenanceRunResponse> {
    const current = await this.settings(projectId);
    const candidates = await this.candidates(projectId, current.intervalDays);
    let jobId: string | null = null;
    let jobNumber: number | null = null;
    if (candidates.length > 0) {
      const started = await this.starter.start({ projectId, instruction: maintenanceInstruction(candidates), label: "Knowledge maintenance", userId, startedBy });
      jobId = started.jobId;
      jobNumber = started.jobNumber;
      await this.db.update(knowledgeEntries).set({ maintenanceCheckedAt: new Date() }).where(inArray(knowledgeEntries.id, candidates.map((candidate) => candidate.id)));
    }
    await this.db
      .insert(projectKnowledgeSettings)
      .values({ projectId, maintenanceLastRunAt: new Date(), maintenanceLastJobId: jobId })
      .onConflictDoUpdate({ target: projectKnowledgeSettings.projectId, set: { maintenanceLastRunAt: new Date(), maintenanceLastJobId: jobId, updatedAt: new Date() } });
    await this.knowledge.changed(projectId);
    return { jobId, jobNumber, candidates: candidates.length };
  }

  /** Projects whose maintenance is due start it (the ticker calls this). */
  async tickDue(now: Date = new Date()): Promise<void> {
    const due = await this.db
      .select({ projectId: projectKnowledgeSettings.projectId, userId: projectKnowledgeSettings.maintenanceUserId })
      .from(projectKnowledgeSettings)
      .where(
        and(
          eq(projectKnowledgeSettings.maintenanceEnabled, true),
          sql`(${projectKnowledgeSettings.maintenanceLastRunAt} is null or ${projectKnowledgeSettings.maintenanceLastRunAt} + make_interval(days => ${projectKnowledgeSettings.maintenanceIntervalDays}) <= ${now.toISOString()}::timestamptz)`,
        ),
      )
      .limit(10);
    for (const project of due) {
      try {
        await this.run(project.projectId, project.userId, "the knowledge maintenance schedule");
      } catch (error: unknown) {
        this.logger.warn(`Maintenance of project ${project.projectId} failed: ${error instanceof Error ? error.message : String(error)}`);
        // Do not retry on every tick: the next attempt follows after the interval.
        await this.db.update(projectKnowledgeSettings).set({ maintenanceLastRunAt: now }).where(eq(projectKnowledgeSettings.projectId, project.projectId));
      }
    }
  }
}
