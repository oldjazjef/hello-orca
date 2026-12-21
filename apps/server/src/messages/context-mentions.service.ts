import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import {
  boardMentionKey,
  CONTEXT_MENTION_JOBS_MAX,
  CONTEXT_MENTIONS_MAX,
  type ContextMention,
  type ContextMentionCandidate,
  extractContextMentions,
  type Job,
  type JobStatus,
  type ProjectReference,
} from "@orca/protocol";
import { and, desc, eq } from "drizzle-orm";
import { BoardService } from "../board/board.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { jobs } from "../db/schema.js";
import { ReferencesService } from "../files/references.service.js";
import { JobsService } from "../jobs/jobs.service.js";

/** How much of a job's task, last reply and final report the agent gets in the note. */
const EXCERPT_MAX = 600;

/**
 * Context mentions in chat messages: `@ref:<slug>`, `@board:<key>` and `@job:<number>`. The composer suggests them; when a
 * message is posted, the server resolves them and appends a note to the text the agent or coordinator receives, so it
 * knows exactly what the human means and which tool reads it. Unknown keys are listed as not found instead of failing.
 */
@Injectable()
export class ContextMentionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly references: ReferencesService,
    private readonly board: BoardService,
    private readonly jobs: JobsService,
  ) {}

  /** Suggestions for the composer: all references, all boards, the newest jobs (latest attempt per number). */
  async candidates(projectId: string): Promise<ContextMentionCandidate[]> {
    const [references, boards, jobRows] = await Promise.all([this.references.list(projectId), this.board.summaries(projectId), this.newestJobs(projectId)]);
    return [
      ...references.map(
        (reference): ContextMentionCandidate => ({
          kind: "ref",
          key: reference.slug,
          label: reference.sheet?.name ?? reference.slug,
          detail: reference.sheet === null ? null : reference.sheet.kind,
          referenceKind: reference.sheet?.kind ?? null,
          elementCount: null,
          jobStatus: null,
        }),
      ),
      ...boards.map(
        (summary): ContextMentionCandidate => ({
          kind: "board",
          key: boardMentionKey(summary.name),
          label: summary.name,
          detail: `${String(summary.elementCount)} elements`,
          referenceKind: null,
          elementCount: summary.elementCount,
          jobStatus: null,
        }),
      ),
      ...jobRows.map(
        (row): ContextMentionCandidate => ({
          kind: "job",
          key: String(row.number),
          label: jobTitle(row.instruction),
          detail: `@${row.agentHandle}`,
          referenceKind: null,
          elementCount: null,
          jobStatus: row.status,
        }),
      ),
    ];
  }

  /**
   * The note for the agent about the context mentions in `body`; `""` without any. More than `CONTEXT_MENTIONS_MAX`
   * mentions are rejected (400) so that a message cannot pull the whole project into a prompt.
   */
  async agentNote(projectId: string, body: string): Promise<string> {
    const mentions = extractContextMentions(body);
    if (mentions.length === 0) {
      return "";
    }
    if (mentions.length > CONTEXT_MENTIONS_MAX) {
      throw new BadRequestException(`At most ${String(CONTEXT_MENTIONS_MAX)} @ref/@board/@job mentions per message.`);
    }
    const needs = (kind: ContextMention["kind"]): boolean => mentions.some((mention) => mention.kind === kind);
    const references = needs("ref") ? await this.references.list(projectId) : [];
    const boards = needs("board") ? await this.board.summaries(projectId) : [];
    const lines: string[] = [];
    for (const mention of mentions) {
      switch (mention.kind) {
        case "ref":
          lines.push(referenceLine(mention.key, references.find((reference) => reference.slug === mention.key)));
          break;
        case "board": {
          const found = boards.find((summary) => boardMentionKey(summary.name) === mention.key);
          lines.push(
            found === undefined
              ? `- @board:${mention.key}: no board with this name in the project (mcp__orca__board_read lists all boards).`
              : `- @board:${mention.key} = board "${found.name}" (${String(found.elementCount)} elements): look at it with mcp__orca__board_view and read it with mcp__orca__board_read, passing board: ${JSON.stringify(found.name)}.`,
          );
          break;
        }
        case "job":
          lines.push(await this.jobLine(projectId, Number(mention.key)));
          break;
      }
    }
    return ["The human points to these items of the project (@ref/@board/@job in the message):", ...lines].join("\n");
  }

  private async jobLine(projectId: string, number: number): Promise<string> {
    const [row] = await this.db
      .select({ id: jobs.id, summary: jobs.summary })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.number, number)))
      .orderBy(desc(jobs.attempt))
      .limit(1);
    const job = row === undefined ? undefined : await this.jobs.view(row.id);
    if (row === undefined || job === undefined) {
      return `- @job:${String(number)}: no job #${String(number)} in the project.`;
    }
    return jobLine(job, row.summary);
  }

  /** The newest jobs, one per number (latest attempt), for the suggestions. */
  private async newestJobs(projectId: string): Promise<{ number: number; instruction: string; agentHandle: string; status: JobStatus }[]> {
    const rows = await this.db
      .select({ number: jobs.number, attempt: jobs.attempt, instruction: jobs.instruction, agentHandle: jobs.agentHandle, status: jobs.status })
      .from(jobs)
      .where(eq(jobs.projectId, projectId))
      .orderBy(desc(jobs.number), desc(jobs.attempt))
      .limit(CONTEXT_MENTION_JOBS_MAX * 2);
    const seen = new Set<number>();
    const unique = rows.filter((row) => {
      if (seen.has(row.number)) {
        return false;
      }
      seen.add(row.number);
      return true;
    });
    return unique.slice(0, CONTEXT_MENTION_JOBS_MAX);
  }
}

/** Line about a reference: what it is and how to read it. */
export function referenceLine(slug: string, reference: ProjectReference | undefined): string {
  if (reference === undefined) {
    return `- @ref:${slug}: no reference with this slug in the project (mcp__orca__list_references lists all).`;
  }
  const name = reference.sheet?.name ?? slug;
  const kind = reference.sheet === null ? "" : `, ${reference.sheet.kind}`;
  const files = reference.images.length + reference.files.length;
  return `- @ref:${slug} = reference "${name}"${kind} (${String(files)} files under references/${slug}/): read it with mcp__orca__read_reference (reference: ${JSON.stringify(slug)}) and follow it for this task.`;
}

/** Line about a job: agent, status, branch, task and its latest result, so the agent can build on it. */
export function jobLine(job: Pick<Job, "number" | "agentHandle" | "status" | "branch" | "instruction" | "latestReply" | "changeSetStatus" | "closedAt">, summary: string | null): string {
  const state = [job.status, job.changeSetStatus === null ? undefined : `change set ${job.changeSetStatus}`, job.closedAt === null ? undefined : "closed"].filter((part) => part !== undefined).join(", ");
  const parts = [`- @job:${String(job.number)} = job #${String(job.number)} by @${job.agentHandle} (${state}), branch ${job.branch}.`, `  Task: ${excerpt(job.instruction)}`];
  if (job.latestReply !== null) {
    parts.push(`  Latest reply: ${excerpt(job.latestReply.body)}`);
  }
  if (summary !== null && summary.trim() !== "") {
    parts.push(`  Final report: ${excerpt(summary)}`);
  }
  return parts.join("\n");
}

/** First characters of a text on one line. */
function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= EXCERPT_MAX ? flat : `${flat.slice(0, EXCERPT_MAX - 1).trimEnd()}…`;
}

/** Short title of a job for the suggestions: first line of the task without leading @mentions, at most 70 characters. */
export function jobTitle(instruction: string): string {
  const text = instruction.trim().replace(/^(\s*@[a-zA-Z0-9-]+)+\s*/, "");
  const firstLine = (text === "" ? instruction : text).split(/\r?\n/, 1)[0]?.replace(/^#+\s*/, "").replace(/\*\*|__|`/g, "").trim() ?? "";
  return firstLine.length <= 70 ? firstLine : `${firstLine.slice(0, 69).trimEnd()}…`;
}
