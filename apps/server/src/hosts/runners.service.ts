import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Runner, RunnerPolicy, StartRunnerMessage } from "@orca/protocol";
import { and, asc, desc, eq, inArray, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AuditService } from "../audit/audit.service.js";
import { toIso } from "../common/time.js";
import { DATABASE, type Database } from "../db/database.module.js";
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
  ) {}

  /** FR-RUN-01: Runner auf einem eigenen, online verbundenen Host starten; der Host bekommt `startRunner`. */
  async start(membership: WorkspaceMembership, projectId: string, hostId: string): Promise<Runner> {
    await this.findProject(membership.workspaceId, projectId);
    const created = await this.db.transaction(async (tx) => {
      // Zeilensperre auf dem Host, damit parallele Starts das Runner-Limit nicht überschreiten.
      const [host] = await tx.select().from(hosts).where(eq(hosts.id, hostId)).for("update");
      if (host?.workspaceId !== membership.workspaceId || host.revokedAt !== null) {
        throw new NotFoundException("Host nicht gefunden.");
      }
      if (host.ownerUserId !== membership.userId) {
        throw new ForbiddenException("Runner können nur auf eigenen Hosts gestartet werden.");
      }
      if (host.status === "paused") {
        throw new ConflictException("Der Host ist pausiert.");
      }
      if (host.status !== "online" || !this.connections.has(hostId)) {
        throw new ConflictException("Der Host ist offline oder nicht mit diesem Server verbunden.");
      }
      const active = await tx
        .select({ projectId: runners.projectId })
        .from(runners)
        .where(and(eq(runners.hostId, hostId), inArray(runners.state, ACTIVE_STATES)));
      if (active.length >= host.maxRunners) {
        throw new ConflictException(`Der Host hat sein Limit von ${String(host.maxRunners)} gleichzeitigen Runnern erreicht.`);
      }
      if (active.some((runner) => runner.projectId === projectId)) {
        throw new ConflictException("Für dieses Projekt läuft auf diesem Host bereits ein Runner.");
      }
      const [row] = await tx.insert(runners).values({ projectId, hostId, ownerUserId: membership.userId }).returning();
      if (row === undefined) {
        throw new Error("Runner nicht angelegt.");
      }
      return row;
    });
    const sent = this.connections.send(hostId, await this.startMessage(created));
    if (!sent) {
      await this.db
        .update(runners)
        .set({ state: "failed", error: "Der Host war beim Start nicht erreichbar.", stoppedAt: new Date() })
        .where(eq(runners.id, created.id));
    }
    await this.announce(projectId, created.id);
    return this.get(created.id);
  }

  /** FR-RUN-05: alle Runner des Projekts, für alle Mitglieder sichtbar (inkl. Policy). Aktive zuerst. */
  async list(workspaceId: string, projectId: string): Promise<Runner[]> {
    await this.findProject(workspaceId, projectId);
    const rows = await this.selectViews(eq(runners.projectId, projectId)).limit(LIST_LIMIT);
    return rows.map(toRunner).sort((a, b) => Number(isStopped(a)) - Number(isStopped(b)));
  }

  /** FR-RUN-05: Policy ändern, nur durch den Besitzer des Runners. */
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
    // Eine geänderte Policy kann wartende Jobs freigeben (oder nicht mehr zulassen).
    await this.scheduler.schedule(projectId);
    return this.get(runnerId);
  }

  /** Stoppt den Runner (Besitzer, Owner und Admins). Der Host bekommt `stopRunner`, der Zustand wird sofort `stopped`. */
  async stop(membership: WorkspaceMembership, projectId: string, runnerId: string): Promise<Runner> {
    const current = await this.findOwned(membership, projectId, runnerId, MANAGER_ROLES.includes(membership.role));
    if (current.state === "starting" || current.state === "running") {
      await this.db.update(runners).set({ state: "stopped", stoppedAt: new Date() }).where(eq(runners.id, runnerId));
      this.connections.send(current.hostId, { type: "stopRunner", runnerId });
      await this.jobs.releaseRunners([runnerId], "Runner gestoppt");
      await this.announce(projectId, runnerId);
    }
    return this.get(runnerId);
  }

  /** Die `startRunner`-Nachricht eines Runners mit den aktuellen Repositories des Projekts. */
  async startMessage(runner: Pick<RunnerRow, "id" | "projectId">): Promise<StartRunnerMessage> {
    const repositories = await this.db
      .select({ alias: projectRepositories.alias, url: projectRepositories.url, defaultBranch: projectRepositories.defaultBranch })
      .from(projectRepositories)
      .where(eq(projectRepositories.projectId, runner.projectId))
      .orderBy(asc(projectRepositories.alias));
    const limits = await this.harness.runnerLimits(runner.projectId);
    const network = await this.harness.networkPolicy(runner.projectId);
    return { type: "startRunner", runnerId: runner.id, projectId: runner.projectId, repositories, ...(Object.keys(limits).length === 0 ? {} : { limits }), network };
  }

  /** Meldet die Änderung allen Replikas (Stream-Abonnenten laden den Runner neu). */
  async announce(projectId: string, runnerId: string): Promise<void> {
    await this.pubsub.publish({ type: "runnerUpdated", projectId, runnerId });
  }

  /** Ein Runner mit Host- und Besitzernamen (für Antworten und Ereignisse). */
  async get(runnerId: string): Promise<Runner> {
    const [row] = await this.selectViews(eq(runners.id, runnerId)).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Runner nicht gefunden.");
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
      throw new NotFoundException("Projekt nicht gefunden.");
    }
  }

  /** Runner im Projekt (404 sonst); gehört er einem anderen Mitglied, 403 (ausser `manager`: Owner und Admins). */
  private async findOwned(membership: WorkspaceMembership, projectId: string, runnerId: string, manager = false): Promise<RunnerRow> {
    await this.findProject(membership.workspaceId, projectId);
    const [row] = await this.db
      .select()
      .from(runners)
      .where(and(eq(runners.id, runnerId), eq(runners.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Runner nicht gefunden.");
    }
    if (!manager && row.ownerUserId !== membership.userId) {
      throw new ForbiddenException("Das ist nicht Ihr Runner. Nur der Besitzer kann ihn ändern.");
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
