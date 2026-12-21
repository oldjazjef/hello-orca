import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { projects } from "../db/schema.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { JobsService } from "../jobs/jobs.service.js";
import { teamOverviews } from "../plans/coordinator.js";

export interface KnowledgeJobRequest {
  readonly projectId: string;
  readonly instruction: string;
  /** Short name for the chat note, e.g. "Knowledge scan". */
  readonly label: string;
  /** Who started it for the note ("a member" for a person, otherwise this text); `null` user = started by hello-orca itself. */
  readonly userId: string | null;
  readonly startedBy: string;
  /** The agent that runs the job; without a value the project's first Claude agent, otherwise any agent. */
  readonly agentId?: string | null | undefined;
}

/**
 * Starts a normal job for a knowledge task (scan, briefing, document extraction, maintenance): a note in the main chat is its
 * thread root. Used by the knowledge API and by the connectors (scheduled syncs have no user).
 */
@Injectable()
export class KnowledgeJobStarter {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
  ) {}

  async start(request: KnowledgeJobRequest): Promise<{ jobId: string; jobNumber: number }> {
    const [project] = await this.db.select({ id: projects.id }).from(projects).where(eq(projects.id, request.projectId)).limit(1);
    if (project === undefined) {
      throw new BadRequestException("The project does not exist.");
    }
    const teams = await teamOverviews(this.db, request.projectId);
    const all = teams.flatMap((overview) => overview.agents.map((agent) => ({ agent, team: overview.team })));
    const chosen = request.agentId === undefined || request.agentId === null ? undefined : all.find((candidate) => candidate.agent.id === request.agentId);
    const target = chosen ?? all.find((candidate) => candidate.agent.capability === "claude") ?? all[0];
    if (target === undefined) {
      throw new BadRequestException(`The project has no agent that could run the ${request.label.toLowerCase()}. Create a team with an agent first.`);
    }
    const created = await this.db.transaction(async (tx) => {
      const root = await this.chat.insert(tx, {
        projectId: request.projectId,
        threadId: null,
        chatId: null,
        kind: "system",
        body: `${request.label} started by ${request.startedBy} for @${target.agent.handle}.`,
      });
      const job = await this.jobs.insertJob(tx, {
        projectId: request.projectId,
        agent: target.agent,
        team: target.team,
        instruction: request.instruction,
        repositoryAliases: await this.jobs.repositoryAliasesFor(tx, request.projectId, target.agent),
        createdByUserId: request.userId,
        threadRoot: root,
      });
      return { root, job };
    });
    await this.chat.announce([created.root]);
    await this.jobs.announce(request.projectId, created.job.id);
    await this.scheduler.schedule(request.projectId);
    return { jobId: created.job.id, jobNumber: created.job.number };
  }
}
