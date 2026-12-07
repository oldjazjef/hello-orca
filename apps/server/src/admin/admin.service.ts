import { Inject, Injectable } from "@nestjs/common";
import {
  ACTIVE_JOB_STATUSES,
  ADMIN_RECENT_JOBS_LIMIT,
  type AdminHost,
  type AdminJob,
  type AdminRunner,
  type AdminRunnerJob,
  type HostStatus,
  type JobStatus,
  type JobStatusCounts,
  type RunnerState,
  type RunnerStateCounts,
  type ServerCounts,
  type ServerDatabaseStatus,
  type ServerInfo,
  type ServerStatus,
} from "@orca/protocol";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { hosts, jobs, projects, runners, users, workspaces } from "../db/schema.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Job-Status, in denen ein Runner den Job gerade bearbeitet. */
const RUNNING_JOB_STATUSES = ["assigned", "running", "waiting_for_input"] as const satisfies readonly JobStatus[];
const FINISHED_JOB_STATUSES = ["succeeded", "failed", "cancelled"] as const satisfies readonly JobStatus[];
const ACTIVE_RUNNER_STATES = ["starting", "running"] as const satisfies readonly RunnerState[];

/** Server-Status für Instanz-Admins (Info, Zähler, Hosts mit Runnern, Jobs); alles per Aggregat-Abfragen, ohne N+1. */
@Injectable()
export class AdminService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  async status(): Promise<ServerStatus> {
    const [database, counts, hostList, activeJobs, recentJobs] = await Promise.all([
      this.databaseStatus(),
      this.counts(),
      this.hosts(),
      this.activeJobs(),
      this.recentJobs(),
    ]);
    return { info: this.info(database), counts, hosts: hostList, activeJobs, recentJobs };
  }

  private info(database: ServerDatabaseStatus): ServerInfo {
    const uptimeSeconds = Math.floor(process.uptime());
    return {
      version: this.config.version,
      startedAt: toIso(new Date(Date.now() - uptimeSeconds * 1000)),
      uptimeSeconds,
      nodeVersion: process.version,
      database,
    };
  }

  /** Latenz einer einfachen Abfrage und Datenbankgrösse; eine nicht erreichbare Datenbank ergibt `ok: false` statt eines Fehlers. */
  private async databaseStatus(): Promise<ServerDatabaseStatus> {
    const started = performance.now();
    try {
      await this.db.execute(sql`SELECT 1`);
    } catch {
      return { ok: false, latencyMs: null, sizeBytes: null };
    }
    const latencyMs = Math.round((performance.now() - started) * 10) / 10;
    try {
      const rows = await this.db.execute<{ size: string }>(sql`SELECT pg_database_size(current_database())::text AS size`);
      const size = Number(rows[0]?.size);
      return { ok: true, latencyMs, sizeBytes: Number.isSafeInteger(size) ? size : null };
    } catch {
      return { ok: true, latencyMs, sizeBytes: null };
    }
  }

  private async counts(): Promise<ServerCounts> {
    const since = new Date(Date.now() - DAY_MS);
    const [[userCount], [workspaceCount], [projectCount], hostRows, runnerRows, jobRows, [recent]] = await Promise.all([
      this.db.select({ value: count() }).from(users),
      this.db.select({ value: count() }).from(workspaces),
      this.db.select({ value: count() }).from(projects),
      this.db.select({ status: hosts.status, value: count() }).from(hosts).where(isNull(hosts.revokedAt)).groupBy(hosts.status),
      this.db.select({ state: runners.state, value: count() }).from(runners).groupBy(runners.state),
      this.db.select({ status: jobs.status, value: count() }).from(jobs).groupBy(jobs.status),
      this.db
        .select({
          finished: sql<number>`count(*) filter (where ${inArray(jobs.status, FINISHED_JOB_STATUSES)})`.mapWith(Number),
          failed: sql<number>`count(*) filter (where ${eq(jobs.status, "failed")})`.mapWith(Number),
        })
        .from(jobs)
        .where(and(isNotNull(jobs.finishedAt), gte(jobs.finishedAt, since))),
    ]);
    const hostCounts = new Map<HostStatus, number>(hostRows.map((row) => [row.status, row.value]));
    const runnerCounts = new Map<RunnerState, number>(runnerRows.map((row) => [row.state, row.value]));
    const jobCounts = new Map<JobStatus, number>(jobRows.map((row) => [row.status, row.value]));
    const runnerState = (state: RunnerState): number => runnerCounts.get(state) ?? 0;
    const jobStatus = (status: JobStatus): number => jobCounts.get(status) ?? 0;
    const runnerStates: RunnerStateCounts = {
      starting: runnerState("starting"),
      running: runnerState("running"),
      stopped: runnerState("stopped"),
      failed: runnerState("failed"),
    };
    const jobStatuses: JobStatusCounts = {
      queued: jobStatus("queued"),
      assigned: jobStatus("assigned"),
      running: jobStatus("running"),
      waiting_for_input: jobStatus("waiting_for_input"),
      succeeded: jobStatus("succeeded"),
      failed: jobStatus("failed"),
      cancelled: jobStatus("cancelled"),
    };
    return {
      users: userCount?.value ?? 0,
      workspaces: workspaceCount?.value ?? 0,
      projects: projectCount?.value ?? 0,
      hosts: { online: hostCounts.get("online") ?? 0, total: [...hostCounts.values()].reduce((sum, value) => sum + value, 0) },
      runners: runnerStates,
      jobs: jobStatuses,
      jobsLast24h: { finished: recent?.finished ?? 0, failed: recent?.failed ?? 0 },
    };
  }

  /** Hosts (ohne widerrufene) mit ihren aktiven Runnern: drei Abfragen, unabhängig von der Anzahl. */
  private async hosts(): Promise<AdminHost[]> {
    const hostRows = await this.db
      .select({
        id: hosts.id,
        name: hosts.name,
        status: hosts.status,
        lastSeenAt: hosts.lastSeenAt,
        workspaceId: hosts.workspaceId,
        workspaceName: workspaces.name,
        ownerName: users.displayName,
        version: hosts.version,
        maxRunners: hosts.maxRunners,
      })
      .from(hosts)
      .innerJoin(workspaces, eq(workspaces.id, hosts.workspaceId))
      .innerJoin(users, eq(users.id, hosts.ownerUserId))
      .where(isNull(hosts.revokedAt))
      .orderBy(workspaces.name, hosts.name);
    if (hostRows.length === 0) {
      return [];
    }
    const runnerRows = await this.db
      .select({
        id: runners.id,
        hostId: runners.hostId,
        state: runners.state,
        policy: runners.policy,
        projectId: runners.projectId,
        projectName: projects.name,
        error: runners.error,
        lastHeartbeatAt: runners.lastHeartbeatAt,
      })
      .from(runners)
      .innerJoin(projects, eq(projects.id, runners.projectId))
      .where(and(inArray(runners.hostId, hostRows.map((host) => host.id)), inArray(runners.state, ACTIVE_RUNNER_STATES)))
      .orderBy(projects.name, runners.createdAt);
    const jobRows =
      runnerRows.length === 0
        ? []
        : await this.db
            .select({ id: jobs.id, number: jobs.number, status: jobs.status, runnerId: jobs.runnerId })
            .from(jobs)
            .where(and(inArray(jobs.runnerId, runnerRows.map((runner) => runner.id)), inArray(jobs.status, RUNNING_JOB_STATUSES)))
            .orderBy(desc(jobs.createdAt));
    const currentJobs = new Map<string, AdminRunnerJob>();
    for (const job of jobRows) {
      if (job.runnerId !== null && !currentJobs.has(job.runnerId)) {
        currentJobs.set(job.runnerId, { id: job.id, number: job.number, status: job.status });
      }
    }
    const runnersByHost = new Map<string, AdminRunner[]>();
    for (const row of runnerRows) {
      const list = runnersByHost.get(row.hostId) ?? [];
      list.push({
        id: row.id,
        state: row.state,
        policy: row.policy,
        projectId: row.projectId,
        projectName: row.projectName,
        error: row.error,
        lastHeartbeatAt: row.lastHeartbeatAt === null ? null : toIso(row.lastHeartbeatAt),
        currentJob: currentJobs.get(row.id) ?? null,
      });
      runnersByHost.set(row.hostId, list);
    }
    return hostRows.map((host) => ({
      id: host.id,
      name: host.name,
      status: host.status,
      lastSeenAt: host.lastSeenAt === null ? null : toIso(host.lastSeenAt),
      workspaceId: host.workspaceId,
      workspaceName: host.workspaceName,
      ownerName: host.ownerName,
      version: host.version,
      maxRunners: host.maxRunners,
      runners: runnersByHost.get(host.id) ?? [],
    }));
  }

  private activeJobs(): Promise<AdminJob[]> {
    return this.jobList(inArray(jobs.status, ACTIVE_JOB_STATUSES), asc(jobs.createdAt), undefined);
  }

  private recentJobs(): Promise<AdminJob[]> {
    return this.jobList(and(inArray(jobs.status, FINISHED_JOB_STATUSES), isNotNull(jobs.finishedAt)), desc(jobs.finishedAt), ADMIN_RECENT_JOBS_LIMIT);
  }

  /** Jobs mit Projekt-, Workspace-, Runner- und Hostnamen in einer einzigen Abfrage. */
  private async jobList(where: SQL | undefined, orderBy: SQL, limit: number | undefined): Promise<AdminJob[]> {
    const query = this.db
      .select({
        id: jobs.id,
        number: jobs.number,
        status: jobs.status,
        agentHandle: jobs.agentHandle,
        agentName: jobs.agentName,
        projectId: jobs.projectId,
        projectName: projects.name,
        workspaceId: projects.workspaceId,
        workspaceName: workspaces.name,
        runnerId: jobs.runnerId,
        hostId: runners.hostId,
        hostName: hosts.name,
        createdAt: jobs.createdAt,
        startedAt: jobs.startedAt,
        finishedAt: jobs.finishedAt,
      })
      .from(jobs)
      .innerJoin(projects, eq(projects.id, jobs.projectId))
      .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .leftJoin(hosts, eq(hosts.id, runners.hostId))
      .where(where)
      .orderBy(orderBy);
    const rows = await (limit === undefined ? query : query.limit(limit));
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      status: row.status,
      agentHandle: row.agentHandle,
      agentName: row.agentName,
      projectId: row.projectId,
      projectName: row.projectName,
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName,
      hostId: row.hostId,
      hostName: row.hostName,
      runnerId: row.runnerId,
      createdAt: toIso(row.createdAt),
      startedAt: row.startedAt === null ? null : toIso(row.startedAt),
      finishedAt: row.finishedAt === null ? null : toIso(row.finishedAt),
      durationMs: row.startedAt !== null && row.finishedAt !== null ? Math.max(0, row.finishedAt.getTime() - row.startedAt.getTime()) : null,
    }));
  }
}
