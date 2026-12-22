import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import {
  boardMentionKey,
  CONTEXT_MENTION_JOBS_MAX,
  CONTEXT_MENTIONS_MAX,
  CONTEXT_MENTION_FILES_MAX,
  type ContextMention,
  type ContextMentionCandidate,
  contextMentionToken,
  extractContextMentions,
  type Job,
  type JobStatus,
  type ProjectFile,
  type ProjectReference,
} from "@orca/protocol";
import { and, desc, eq } from "drizzle-orm";
import { BoardService } from "../board/board.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { jobs } from "../db/schema.js";
import { FilesService } from "../files/files.service.js";
import { ReferencesService } from "../files/references.service.js";

/** Loads a job for its line in the note (`JobsService.view`; passed in, since jobs themselves resolve their prompts here). */
export type JobViewer = (jobId: string) => Promise<Job | undefined>;

/** How much of a job's task, last reply and final report the agent gets in the note. */
const EXCERPT_MAX = 600;

/**
 * Context mentions in chat messages and prompts: `@ref:<slug>`, `@board:<key>`, `@file:<path>` and `@job:<number>`. The
 * editors suggest them; when a message is posted or a job is assigned, the server resolves them and appends a note to the
 * text the agent or coordinator receives, so it knows exactly what the human means and which tool reads it. Unknown keys
 * are listed as not found instead of failing.
 */
@Injectable()
export class ContextMentionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly references: ReferencesService,
    private readonly board: BoardService,
    private readonly files: FilesService,
  ) {}

  /**
   * Suggestions for the editors: all references, all boards, the newest jobs (latest attempt per number) and, if asked
   * for (`withFiles`; older apps do not know the kind), the last changed files.
   */
  async candidates(projectId: string, withFiles: boolean): Promise<ContextMentionCandidate[]> {
    const [references, boards, jobRows, files] = await Promise.all([
      this.references.list(projectId),
      this.board.summaries(projectId),
      this.newestJobs(projectId),
      withFiles ? this.files.newest(projectId, CONTEXT_MENTION_FILES_MAX) : [],
    ]);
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
      // A path with a quotation mark cannot be written as a mention.
      ...files
        .filter((file) => !file.path.includes('"'))
        .map(
          (file): ContextMentionCandidate => ({
            kind: "file",
            key: file.path,
            label: file.path.slice(file.path.lastIndexOf("/") + 1),
            detail: null,
            referenceKind: null,
            elementCount: null,
            jobStatus: null,
          }),
        ),
    ];
  }

  /**
   * The note for the agent about the context mentions in a message; `""` without any. More than `CONTEXT_MENTIONS_MAX`
   * mentions are rejected (400) so that a message cannot pull the whole project into a prompt.
   */
  async agentNote(projectId: string, body: string, viewJob: JobViewer): Promise<string> {
    const mentions = extractContextMentions(body);
    if (mentions.length > CONTEXT_MENTIONS_MAX) {
      throw new BadRequestException(`At most ${String(CONTEXT_MENTIONS_MAX)} @ref/@board/@file/@job mentions per message.`);
    }
    return noteOf("The human points to these items of the project (@ref/@board/@file/@job in the message):", await this.lines(projectId, mentions, viewJob));
  }

  /**
   * The note about the context mentions in prompt texts (team, agent, project memory, or a task that did not come from
   * the chat); `""` without any. Resolved when a job is assigned, so it is up to date. Only the first
   * `CONTEXT_MENTIONS_MAX` count: a job must not fail because of its prompt. Mentions that `text` already explains (the
   * note of `agentNote`) are left out.
   */
  async promptNote(projectId: string, text: string, viewJob: JobViewer): Promise<string> {
    const mentions = extractContextMentions(text).filter((mention) => !text.includes(`\n${linePrefix(mention)} = `) && !text.includes(`\n${linePrefix(mention)}: no `));
    return noteOf("Your instructions point to these items of the project (@ref/@board/@file/@job); open those that matter for the task:", await this.lines(projectId, mentions.slice(0, CONTEXT_MENTIONS_MAX), viewJob));
  }

  /** One line per mention: what it is and how to read it. */
  private async lines(projectId: string, mentions: readonly ContextMention[], viewJob: JobViewer): Promise<string[]> {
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
              ? `${linePrefix(mention)}: no board with this name in the project (mcp__orca__board_read lists all boards).`
              : `${linePrefix(mention)} = board "${found.name}" (${String(found.elementCount)} elements): look at it with mcp__orca__board_view and read it with mcp__orca__board_read, passing board: ${JSON.stringify(found.name)}.`,
          );
          break;
        }
        case "file":
          lines.push(fileLine(mention, await this.files.findByPath(projectId, mention.key)));
          break;
        case "job":
          lines.push(await this.jobLine(projectId, Number(mention.key), viewJob));
          break;
      }
    }
    return lines;
  }

  private async jobLine(projectId: string, number: number, viewJob: JobViewer): Promise<string> {
    const [row] = await this.db
      .select({ id: jobs.id, summary: jobs.summary })
      .from(jobs)
      .where(and(eq(jobs.projectId, projectId), eq(jobs.number, number)))
      .orderBy(desc(jobs.attempt))
      .limit(1);
    const job = row === undefined ? undefined : await viewJob(row.id);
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

/** Start of a mention's line in the note, e.g. `- @ref:mira`. */
function linePrefix(mention: ContextMention): string {
  return `- @${contextMentionToken(mention)}`;
}

function noteOf(intro: string, lines: readonly string[]): string {
  return lines.length === 0 ? "" : [intro, ...lines].join("\n");
}

/** Line about a file: type, size and how to fetch it. */
export function fileLine(mention: ContextMention, file: ProjectFile | undefined): string {
  return file === undefined
    ? `${linePrefix(mention)}: no file with this path in Files (mcp__orca__list_files lists all).`
    : `${linePrefix(mention)} = file in Files (${file.mimeType.split(";", 1)[0] ?? file.mimeType}, ${String(file.sizeBytes)} bytes): fetch it with mcp__orca__read_file (path: ${JSON.stringify(file.path)}).`;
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
