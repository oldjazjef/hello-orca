import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Runner, RunnerPolicy, StartRunnerMessage } from "@orca/protocol";
import { and, asc, desc, eq, inArray, isNull, notExists, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AuditService } from "../audit/audit.service.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { ModelProvidersService } from "../providers/model-providers.service.js";
import { hosts, projectRepositories, projects, type Runner as RunnerRow, runners, users } from "../db/schema.js";
import { MANAGER_ROLES, type WorkspaceMembership } from "../workspaces/workspace-access.guard.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { HarnessService } from "../harness/harness.service.js";
import { JobsService } from "../jobs/jobs.service.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { HostConnections } from "./host-connections.js";

const ACTIVE_STATES = ["starting", "running"] as const;
const LIST_LIMIT = 100;

@Injectable()
export class RunnersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly connections: HostConnections,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly harness: HarnessService,
    private readonly providers: ModelProvidersService,
  ) {}

  /** FR-RUN-01: start a runner on an own, online connected host; the host gets `startRunner`. */
  async start(membership: WorkspaceMembership, projectId: string, hostId: string): Promise<Runner> {
    await this.findProject(membership.workspaceId, projectId);
    const created = await this.db.transaction(async (tx) => {
      // Row lock on the host so that parallel starts do not exceed the runner limit.
      const [host] = await tx.select().from(hosts).where(eq(hosts.id, hostId)).for("update");
      if (host?.workspaceId !== membership.workspaceId || host.revokedAt !== null) {
        throw new NotFoundException("Host not found.");
      }
      if (host.ownerUserId !== membership.userId) {
        throw new ForbiddenException("Runners can only be started on your own hosts.");
      }
      if (host.status === "paused") {
        throw new ConflictException("The host is paused.");
      }
      if (host.status !== "online" || !this.connections.has(hostId)) {
        throw new ConflictException("The host is offline or not connected to this server.");
      }
      const active = await tx
        .select({ projectId: runners.projectId })
        .from(runners)
        .where(and(eq(runners.hostId, hostId), inArray(runners.state, ACTIVE_STATES)));
      if (active.length >= host.maxRunners) {
        throw new ConflictException(`The host has reached its limit of ${String(host.maxRunners)} concurrent runners.`);
      }
      if (active.some((runner) => runner.projectId === projectId)) {
        throw new ConflictException("A runner is already running for this project on this host.");
      }
      const [row] = await tx.insert(runners).values({ projectId, hostId, ownerUserId: membership.userId }).returning();
      if (row === undefined) {
        throw new Error("Runner not created.");
      }
      return row;
    });
    const sent = this.connections.send(hostId, await this.startMessage(created));
    if (!sent) {
      await this.db
        .update(runners)
        .set({ state: "failed", error: "The host was not reachable at start.", stoppedAt: new Date() })
        .where(eq(runners.id, created.id));
    }
    await this.announce(projectId, created.id);
    return this.get(created.id);
  }

  /**
   * FR-RUN-05: the runners of the project, visible to all members (including policy). Active first. Every restart of a host
   * leaves an ended runner behind; jobs still refer to it, so the row stays. Of the ended runners, the list therefore only
   * contains the one that is the latest on its host (it shows why nothing runs there), and none of removed hosts.
   */
  async list(workspaceId: string, projectId: string): Promise<Runner[]> {
    await this.findProject(workspaceId, projectId);
    const newer = alias(runners, "newer_runners");
    const isLatestOnHost = notExists(
      this.db
        .select({ id: newer.id })
        .from(newer)
        .where(
          and(
            eq(newer.projectId, runners.projectId),
            eq(newer.hostId, runners.hostId),
            sql`(${newer.createdAt}, ${newer.id}) > (${runners.createdAt}, ${runners.id})`,
          ),
        ),
    );
    const rows = await this.selectViews(
      and(eq(runners.projectId, projectId), or(inArray(runners.state, ACTIVE_STATES), and(isNull(hosts.revokedAt), isLatestOnHost))),
    ).limit(LIST_LIMIT);
    return rows.map(toRunner).sort((a, b) => Number(isStopped(a)) - Number(isStopped(b)));
  }

  /** FR-RUN-05: change policy, by the runner's owner only. */
  async updatePolicy(membership: WorkspaceMembership, projectId: string, runnerId: string, policy: RunnerPolicy): Promise<Runner> {
    const current = await this.findOwned(membership, projectId, runnerId);
    await this.db.transaction(async (tx) => {
      await tx.update(runners).set({ policy }).where(eq(runners.id, runnerId));
      await this.audit.record(tx, {
        workspaceId: membership.workspaceId,
        actorUserId: membership.userId,
        action: "runner.policy_changed",
        target: { runnerId, projectId, from: current.policy, to: policy },
      });
    });
    await this.announce(projectId, runnerId);
    // A changed policy can release waiting jobs (or no longer allow them).
    await this.scheduler.schedule(projectId);
    return this.get(runnerId);
  }

  /** Stops the runner (owner, owners and admins). The host gets `stopRunner`, the state becomes `stopped` immediately. */
  async stop(membership: WorkspaceMembership, projectId: string, runnerId: string): Promise<Runner> {
    const current = await this.findOwned(membership, projectId, runnerId, MANAGER_ROLES.includes(membership.role));
    if (current.state === "starting" || current.state === "running") {
      await this.db.update(runners).set({ state: "stopped", stoppedAt: new Date() }).where(eq(runners.id, runnerId));
      this.connections.send(current.hostId, { type: "stopRunner", runnerId });
      await this.jobs.releaseRunners([runnerId], "Runner stopped");
      await this.announce(projectId, runnerId);
    }
    return this.get(runnerId);
  }

  /** The `startRunner` message of a runner with the project's current repositories. */
  async startMessage(runner: Pick<RunnerRow, "id" | "projectId">): Promise<StartRunnerMessage> {
    const repositories = await this.db
      .select({ alias: projectRepositories.alias, url: projectRepositories.url, defaultBranch: projectRepositories.defaultBranch })
      .from(projectRepositories)
      .where(eq(projectRepositories.projectId, runner.projectId))
      .orderBy(asc(projectRepositories.alias));
    const limits = await this.harness.runnerLimits(runner.projectId);
    const policy = await this.harness.networkPolicy(runner.projectId);
    // The hosts of the model providers that the project's agents use are allowed in addition (FR-PROV-03).
    const providerHosts = policy.mode === "allowlist" ? await this.providers.allowHosts(runner.projectId) : [];
    const network = policy.mode === "allowlist" ? { mode: policy.mode, allow: [...new Set([...policy.allow, ...providerHosts])] } : policy;
    return { type: "startRunner", runnerId: runner.id, projectId: runner.projectId, repositories, ...(Object.keys(limits).length === 0 ? {} : { limits }), network };
  }

  /** Announces the change to all replicas (stream subscribers reload the runner). */
  async announce(projectId: string, runnerId: string): Promise<void> {
    await this.pubsub.publish({ type: "runnerUpdated", projectId, runnerId });
  }

  /** A runner with host and owner names (for responses and events). */
  async get(runnerId: string): Promise<Runner> {
    const [row] = await this.selectViews(eq(runners.id, runnerId)).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Runner not found.");
    }
    return toRunner(row);
  }

  private selectViews(where: SQL | undefined) {
    const owners = alias(users, "runner_owners");
    return this.db
      .select({ runner: runners, hostName: hosts.name, ownerName: owners.displayName })
      .from(runners)
      .innerJoin(hosts, eq(hosts.id, runners.hostId))
      .innerJoin(owners, eq(owners.id, runners.ownerUserId))
      .where(where)
      .orderBy(desc(runners.createdAt), desc(runners.id));
  }

  private async findProject(workspaceId: string, projectId: string): Promise<void> {
    const [row] = await this.db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Project not found.");
    }
  }

  /** Runner in the project (404 otherwise); if it belongs to another member, 403 (except `manager`: owners and admins). */
  private async findOwned(membership: WorkspaceMembership, projectId: string, runnerId: string, manager = false): Promise<RunnerRow> {
    await this.findProject(membership.workspaceId, projectId);
    const [row] = await this.db
      .select()
      .from(runners)
      .where(and(eq(runners.id, runnerId), eq(runners.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Runner not found.");
    }
    if (!manager && row.ownerUserId !== membership.userId) {
      throw new ForbiddenException("This is not your runner. Only the owner can change it.");
    }
    return row;
  }
}

function isStopped(runner: Runner): boolean {
  return runner.state === "stopped" || runner.state === "failed";
}

function toRunner(row: { runner: RunnerRow; hostName: string; ownerName: string }): Runner {
  const { runner } = row;
  return {
    id: runner.id,
    projectId: runner.projectId,
    hostId: runner.hostId,
    hostName: row.hostName,
    ownerId: runner.ownerUserId,
    ownerName: row.ownerName,
    policy: runner.policy,
    state: runner.state,
    error: runner.error,
    createdAt: toIso(runner.createdAt),
    stoppedAt: runner.stoppedAt === null ? null : toIso(runner.stoppedAt),
    lastHeartbeatAt: runner.lastHeartbeatAt === null ? null : toIso(runner.lastHeartbeatAt),
  };
}
