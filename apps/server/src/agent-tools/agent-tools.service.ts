import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type ReferenceHistoryEntry,
  type ReferenceSlug,
  AgentOutcome,
  type AgentRequestMessage,
  type AgentResponseMessage,
  type AgentToolResult,
  type AskHumanInput,
  detectImageType,
  IMAGE_MAX_BYTES,
  type JobStatus,
  type PostImageInput,
  type PostMessageInput,
  type ReadMessagesInput,
  type ReadMessagesResult,
  findReference,
  type ImageReview,
  type ProjectFile,
  type QuestionOption,
  REFERENCE_IMAGE_TYPES,
  type KnowledgeFlagInput,
  type KnowledgeLinkInput,
  type KnowledgeProposeInput,
  type ReportBlockedInput,
  type RequestReviewInput,
  type ReviewVerdict,
  isCoordinatorCall,
} from "@orca/protocol";
import { and, desc, eq, isNotNull, isNull, or } from "drizzle-orm";
import { KnowledgeDocumentsService } from "../knowledge/knowledge-documents.service.js";
import { KnowledgeAgentService, type KnowledgeToolOutcome } from "../knowledge/knowledge-agent.service.js";
import { type KnowledgeFeedback, KnowledgeFeedbackService } from "../knowledge/knowledge-feedback.service.js";
import { ChatService } from "../chat/chat.service.js";
import { MentionsService } from "../chat/mentions.service.js";
import { FilesService } from "../files/files.service.js";
import { ReferencesService } from "../files/references.service.js";
import { HarnessService } from "../harness/harness.service.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type AgentQuestionRow, type AgentRequestRow, agentQuestions, agentRequests, type ChatMessageRow, chatMessages, type JobRow, jobs, messageAttachments, projects, runners } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";

/** Statuses in which the agent may call tools (FR-MCP-02/03/05). */
const LIVE_STATUSES: readonly JobStatus[] = ["running", "waiting_for_input"];

/** A job whose runner is on the requesting host. */
interface OwnedJob {
  readonly id: string;
  readonly number: number;
  readonly status: JobStatus;
  readonly projectId: string;
  readonly workspaceId: string;
  readonly agentId: string | null;
  readonly threadRootMessageId: string;
  /** The job's chat (`null` = main chat); `read_messages` with `scope: "main"` reads its history. */
  readonly chatId: string | null;
}

/** What to report after committing a human's answer (FR-MCP-03). */
export interface AnswerEffects {
  readonly projectId: string;
  readonly jobId: string;
  readonly jobNumber: number;
  /** The question in the thread and its copy in the main chat. */
  readonly questionMessageIds: readonly string[];
  readonly requestId: string;
  /** For a review against a reference: the entry for the reference's history, written after the commit. */
  readonly referenceHistory?: { readonly slug: ReferenceSlug; readonly entry: ReferenceHistoryEntry } | undefined;
  /** For a rejection with a reason: what the knowledge base learns from it (a proposed rule), recorded after the commit. */
  readonly feedback?: KnowledgeFeedback | undefined;
}

/** A job that waits for an answer in a thread (for the note when a reply is not clearly addressed). */
export interface WaitingJob {
  readonly number: number;
  readonly agentName: string;
  /** Waits for an image review (otherwise for an answer to a question). */
  readonly review: boolean;
}

/** What a closed question is attached to, so the host can deliver the server's answer. */
interface ClosedQuestion {
  readonly requestId: string;
  readonly messageIds: readonly string[];
}

/** A human's answer to a question or review. */
export interface AnswerInput {
  readonly answer: ChatMessageRow;
  readonly authorName: string | null;
  /** Answer text for an ordinary question. */
  readonly agentText: string;
  readonly choice: number | null;
  readonly text: string | null;
  /** One verdict per image for a review answered with the review card; otherwise `null`. */
  readonly verdicts: ReviewVerdict[] | null;
  /** Per image of a review: the copy in Files with the marks drawn in (`undefined` for images without marks). */
  readonly marked?: readonly (string | undefined)[] | undefined;
}

/** Result of a request before it is sent as a message; `undefined`: no answer yet (open question). */
type Reply = AgentOutcome | undefined;

/**
 * Tools of the runner MCP (FR-MCP-02/03/05): a host forwards a job's calls, the server executes them.
 *
 * Every call is deduplicated by (job, request): a retry after a reconnect returns the stored
 * result but creates no second message. A question (`ask_human`) stays open until a human answers in the thread;
 * then the result goes to the host. Open questions are closed as soon as the job ends.
 */
@Injectable()
export class AgentToolsService {
  private readonly logger = new Logger("AgentTools");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly mentions: MentionsService,
    private readonly files: FilesService,
    private readonly references: ReferencesService,
    private readonly harness: HarnessService,
    private readonly knowledge: KnowledgeAgentService,
    private readonly feedback: KnowledgeFeedbackService,
    private readonly documents: KnowledgeDocumentsService,
  ) {}

  /**
   * Processes a tool call from a host. Returns the answer that now goes to the host; `undefined` if
   * the request is an open question (the answer follows as soon as a human has answered).
   */
  async handle(hostId: string, request: AgentRequestMessage): Promise<AgentResponseMessage | undefined> {
    const job = await this.ownedJob(hostId, request.jobId);
    if (job === undefined) {
      return this.reply(request.jobId, request.requestId, failure("The job is not active on this host."));
    }
    const call = request.call;
    if (isCoordinatorCall(call)) {
      // `CoordinatorToolsService` handles these tools; the host gateway forwards them there.
      return this.reply(job.id, request.requestId, failure("This tool is not available here."));
    }
    if (call.tool === "knowledge_search") {
      return this.guarded(job, request, async () => fromKnowledge(await this.knowledge.search(job, call.input)));
    }
    if (call.tool === "knowledge_get") {
      return this.guarded(job, request, async () => fromKnowledge(await this.knowledge.get(job, call.input)));
    }
    if (call.tool === "knowledge_related") {
      return this.guarded(job, request, async () => fromKnowledge(await this.knowledge.related(job, call.input)));
    }
    if (call.tool === "knowledge_insights") {
      return this.guarded(job, request, async () => fromKnowledge(await this.knowledge.insights(job, call.input)));
    }
    if (call.tool === "knowledge_rules") {
      return this.guarded(job, request, async () => fromKnowledge(await this.knowledge.rules(job, call.input)));
    }
    if (call.tool === "knowledge_documents") {
      return this.guarded(job, request, async () => fromKnowledge(await this.documents.agentList(job, call.input)));
    }
    if (call.tool === "knowledge_document_read") {
      return this.guarded(job, request, async () => fromKnowledge(await this.documents.agentRead(job, call.input)));
    }
    if (call.tool === "read_messages") {
      // Reading changes nothing and is not stored; a retry returns the same history.
      return this.guarded(job, request, () => this.readMessages(job, call.input));
    }
    const stored = await this.storedOutcome(job.id, request.requestId);
    if (stored !== undefined) {
      return stored.outcome === undefined ? undefined : this.reply(job.id, request.requestId, stored.outcome);
    }
    if (!LIVE_STATUSES.includes(job.status)) {
      return this.reply(job.id, request.requestId, failure(`The job is no longer running (status: ${statusLabel(job.status)}).`));
    }
    if (call.tool === "post_message") {
      return this.guarded(job, request, () => this.postMessage(job, request.requestId, call.input));
    }
    if (call.tool === "post_image") {
      return this.guarded(job, request, () => this.postImage(job, request.requestId, call.input));
    }
    if (call.tool === "report_blocked") {
      return this.guarded(job, request, () => this.reportBlocked(job, request.requestId, call.input));
    }
    if (call.tool === "request_review") {
      return this.guarded(job, request, () => this.requestReview(job, request.requestId, call.input));
    }
    if (call.tool === "knowledge_propose") {
      return this.guarded(job, request, () => this.knowledgePropose(job, request.requestId, call.input));
    }
    if (call.tool === "knowledge_link") {
      return this.guarded(job, request, () => this.knowledgeLink(job, request.requestId, call.input));
    }
    if (call.tool === "knowledge_flag") {
      return this.guarded(job, request, () => this.knowledgeFlag(job, request.requestId, call.input));
    }
    return this.guarded(job, request, () => this.askHuman(job, request.requestId, call.input));
  }

  /** The stored result of a request as soon as it exists (after a human's answer or immediately). */
  async outcomeMessage(hostId: string, jobId: string, requestId: string): Promise<AgentResponseMessage | undefined> {
    const job = await this.ownedJob(hostId, jobId);
    if (job === undefined) {
      return undefined;
    }
    const stored = await this.storedOutcome(job.id, requestId);
    return stored?.outcome === undefined ? undefined : this.reply(job.id, requestId, stored.outcome);
  }

  /**
   * A human's message in a job's thread answers the open question (FR-MCP-03). Runs in the same
   * transaction context as storing the message. `undefined` if no question is open.
   *
   * Several jobs of one work can wait at the same time (e.g. three image reviews). The message goes to exactly one:
   * the job of the sub-task the human replied in, else the job whose number the text names ("#12 …"), else the only
   * waiting job. If that is still not clear, it goes to none: `ambiguous` lists the waiting jobs so that the caller
   * can ask the human which one is meant (instead of guessing and handing the answer to the wrong job).
   */
  async answerOpenQuestion(
    tx: Transaction,
    input: {
      readonly projectId: string;
      /** The work's thread. */
      readonly threadId: string;
      /** The root the human replied to: the thread itself or a sub-task in it; its job's question comes first. */
      readonly focusRootId: string;
      readonly answer: ChatMessageRow;
      readonly authorName: string | null;
      /** Answer text for the agent; without a value, the message text (with files, supplemented by their paths). */
      readonly answerText?: string | undefined;
    },
  ): Promise<AnswerEffects | { readonly ambiguous: readonly WaitingJob[] } | undefined> {
    const rows = await tx
      .select({ question: agentQuestions, job: jobs })
      .from(agentQuestions)
      .innerJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .leftJoin(chatMessages, eq(chatMessages.id, jobs.threadRootMessageId))
      .where(
        and(
          // Questions of the thread's own job and of its sub-tasks (their roots are messages in the thread).
          or(eq(jobs.threadRootMessageId, input.threadId), eq(chatMessages.threadId, input.threadId)),
          eq(jobs.projectId, input.projectId),
          isNull(agentQuestions.answeredAt),
          isNull(agentQuestions.closedAt),
        ),
      )
      .orderBy(desc(agentQuestions.createdAt));
    const row = pickQuestion(rows, input.focusRootId, input.answer.body);
    if (row === undefined) {
      return rows.length === 0 ? undefined : { ambiguous: rows.map((entry) => ({ number: entry.job.number, agentName: entry.job.agentName, review: entry.question.review !== null })) };
    }
    return this.applyAnswer(tx, row, {
      answer: input.answer,
      authorName: input.authorName,
      agentText: input.answerText ?? input.answer.body,
      choice: null,
      text: input.answer.body,
      verdicts: null,
    });
  }

  /**
   * Answers a specific question, chosen in the main chat or in the thread via its card (option and/or free text).
   * `answer` is the answer message in the job's thread, stored in the same transaction context. `undefined` if
   * the question has meanwhile been answered or closed (the transaction is then discarded).
   */
  async answerQuestion(
    tx: Transaction,
    questionId: string,
    input: AnswerInput,
  ): Promise<AnswerEffects | undefined> {
    const [row] = await tx
      .select({ question: agentQuestions, job: jobs })
      .from(agentQuestions)
      .innerJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .where(and(eq(agentQuestions.id, questionId), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)))
      .limit(1);
    return row === undefined ? undefined : this.applyAnswer(tx, row, input);
  }

  /** Marks the question as answered, stores the result for the agent, and lets the job continue. */
  private async applyAnswer(
    tx: Transaction,
    row: { readonly question: AgentQuestionRow; readonly job: JobRow },
    input: AnswerInput,
  ): Promise<AnswerEffects | undefined> {
    const answered = await tx
      .update(agentQuestions)
      .set({
        answeredMessageId: input.answer.id,
        answeredAt: new Date(),
        answerChoice: input.choice,
        answerText: input.text === null || input.text === "" ? null : input.text,
        answeredByName: input.authorName,
        reviewVerdicts: input.verdicts,
      })
      .where(and(eq(agentQuestions.id, row.question.id), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)))
      .returning({ id: agentQuestions.id });
    if (answered.length === 0) {
      return undefined;
    }
    const review = row.question.review;
    const text = input.text === null || input.text === "" ? null : input.text;
    const outcome: AgentOutcome = {
      ok: true,
      result:
        review === null
          ? { tool: "ask_human", messageId: input.answer.id, answer: input.agentText, author: input.authorName, choice: input.choice }
          : {
              tool: "request_review",
              messageId: input.answer.id,
              author: input.authorName,
              images:
                input.verdicts === null
                  ? null
                  : review.images.map((image, index) => {
                      const marked = input.marked?.[index];
                      return { path: image.path, ...(input.verdicts?.[index] ?? { approved: false, comment: "", marks: [] }), ...(marked === undefined ? {} : { marked }) };
                    }),
              // Answered in words: the agent gets the text with attached files and board context, like for a question.
              comment: input.verdicts === null ? (input.agentText === "" ? text : input.agentText) : text,
            },
    };
    await tx
      .update(agentRequests)
      .set({ outcome, completedAt: new Date() })
      .where(and(eq(agentRequests.jobId, row.job.id), eq(agentRequests.requestId, row.question.requestId)));

    // The agent gets the answer only once its runner has a free slot: the scheduler releases it (`JobScheduler`).
    await tx
      .update(jobs)
      .set({ resumeRequestId: row.question.requestId })
      .where(and(eq(jobs.id, row.job.id), eq(jobs.status, "waiting_for_input")));
    return {
      projectId: row.job.projectId,
      jobId: row.job.id,
      jobNumber: row.job.number,
      questionMessageIds: questionMessageIdsOf(row.question),
      requestId: row.question.requestId,
      feedback: review === null || input.verdicts === null ? undefined : reviewFeedback(row.job, row.question.id, review, input),
      referenceHistory:
        review?.reference === null || review?.reference === undefined
          ? undefined
          : { slug: review.reference.slug, entry: reviewHistoryEntry(review.images.map((image) => image.path), input, row.job.number) },
    };
  }

  /**
   * After committing an answer: record it, show the question again (thread and main chat) and announce the job. The
   * caller then runs the `JobScheduler`, which hands the answer to the host once the runner has a free slot.
   */
  async announceAnswer(effects: AnswerEffects): Promise<void> {
    if (effects.referenceHistory !== undefined) {
      await this.references.addHistory(effects.projectId, effects.referenceHistory.slug, effects.referenceHistory.entry, { kind: "agent", jobId: effects.jobId });
    }
    if (effects.feedback !== undefined) {
      await this.feedback.record(effects.feedback);
    }
    await this.chat.announceUpdated(effects.questionMessageIds.map((id) => ({ id, projectId: effects.projectId })));
    await this.pubsub.publish({ type: "jobUpdated", projectId: effects.projectId, jobId: effects.jobId });
  }

  /**
   * Closes all open questions of a job (cancellation, end, time limit, runner gone). The host gets an
   * error answer for each question so that Claude does not wait forever.
   */
  async closeOpenQuestions(jobId: string, reason: string): Promise<void> {
    const closed = await this.db.transaction(async (tx): Promise<{ closed: ClosedQuestion[]; projectId: string | undefined; hostId: string | undefined }> => {
      const [job] = await tx
        .select({ projectId: jobs.projectId, hostId: runners.hostId })
        .from(jobs)
        .leftJoin(runners, eq(runners.id, jobs.runnerId))
        .where(eq(jobs.id, jobId))
        .limit(1);
      const open = await tx
        .select({ id: agentQuestions.id, requestId: agentQuestions.requestId, messageId: agentQuestions.messageId, mainMessageId: agentQuestions.mainMessageId })
        .from(agentQuestions)
        .where(and(eq(agentQuestions.jobId, jobId), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)));
      const now = new Date();
      for (const question of open) {
        await tx.update(agentQuestions).set({ closedAt: now }).where(eq(agentQuestions.id, question.id));
        await tx
          .update(agentRequests)
          .set({ outcome: failure(reason), completedAt: now })
          .where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, question.requestId)));
      }
      return { closed: open.map((question) => ({ requestId: question.requestId, messageIds: questionMessageIdsOf(question) })), projectId: job?.projectId, hostId: job?.hostId ?? undefined };
    });
    if (closed.projectId === undefined || closed.closed.length === 0) {
      return;
    }
    const projectId = closed.projectId;
    const messages = closed.closed.flatMap((question) => question.messageIds.map((id) => ({ id, projectId })));
    await this.chat.announceUpdated(messages);
    for (const question of closed.closed) {
      if (closed.hostId !== undefined) {
        await this.pubsub.publish({ type: "hostAgentResponse", hostId: closed.hostId, jobId, requestId: question.requestId });
      }
    }
  }

  private async postMessage(job: OwnedJob, requestId: string, input: PostMessageInput): Promise<Reply> {
    const outcome = await this.db.transaction(async (tx): Promise<{ message: ChatMessageRow; outcome: AgentOutcome } | undefined> => {
      if (!(await this.claim(tx, job, requestId, "post_message"))) {
        return undefined;
      }
      const message = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
        kind: "agent",
        authorAgentId: job.agentId ?? undefined,
        body: input.text,
        jobId: job.id,
      });
      const result: AgentOutcome = { ok: true, result: { tool: "post_message", messageId: message.id } };
      await this.complete(tx, job.id, requestId, result);
      return { message, outcome: result };
    });
    if (outcome === undefined) {
      // Delivered twice: the stored answer applies.
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    await this.chat.announce([outcome.message]);
    return outcome.outcome;
  }

  /** Stores an image as an agent message. The bytes live only in `message_attachments`, never in the stored result. */
  private async postImage(job: OwnedJob, requestId: string, input: PostImageInput): Promise<Reply> {
    const data = Buffer.from(input.data, "base64");
    if (data.byteLength === 0 || data.byteLength > IMAGE_MAX_BYTES) {
      return failure(`The image is empty or larger than ${String(IMAGE_MAX_BYTES / 1024 / 1024)} MB.`);
    }
    // The type only counts if the bytes confirm it; the caller's claim alone is not enough.
    if (detectImageType(data) !== input.mimeType) {
      return failure("The file is not a valid image (PNG, JPEG, GIF or WebP).");
    }
    const outcome = await this.db.transaction(async (tx): Promise<{ message: ChatMessageRow; outcome: AgentOutcome } | undefined> => {
      if (!(await this.claim(tx, job, requestId, "post_image"))) {
        return undefined;
      }
      const message = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
        kind: "agent",
        authorAgentId: job.agentId ?? undefined,
        body: input.caption ?? "",
        jobId: job.id,
      });
      const [attachment] = await tx
        .insert(messageAttachments)
        .values({ messageId: message.id, mimeType: input.mimeType, fileName: input.fileName, sizeBytes: data.byteLength, data })
        .returning({ id: messageAttachments.id });
      if (attachment === undefined) {
        throw new Error("Image not stored.");
      }
      const result: AgentOutcome = { ok: true, result: { tool: "post_image", messageId: message.id, attachmentId: attachment.id } };
      await this.complete(tx, job.id, requestId, result);
      return { message, outcome: result };
    });
    if (outcome === undefined) {
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    // Deliberately not placed on the board: images go there only when a human asks for it (board_edit add_image).
    await this.chat.announce([outcome.message]);
    return outcome.outcome;
  }

  /** `knowledge_propose`: stored once per request, so that a retry after a reconnect creates no second entry. */
  private async knowledgePropose(job: OwnedJob, requestId: string, input: KnowledgeProposeInput): Promise<Reply> {
    const outcome = await this.db.transaction(async (tx): Promise<AgentOutcome | undefined> => {
      if (!(await this.claim(tx, job, requestId, "knowledge_propose"))) {
        return undefined;
      }
      const result = fromKnowledge(await this.knowledge.propose(tx, job, input));
      await this.complete(tx, job.id, requestId, result);
      return result;
    });
    if (outcome === undefined) {
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    if (outcome.ok) {
      await this.knowledge.announce(job.projectId);
    }
    return outcome;
  }

  /** `knowledge_link`: attaches a job, plan, pull request or test to an entry; stored once per request. */
  private async knowledgeLink(job: OwnedJob, requestId: string, input: KnowledgeLinkInput): Promise<Reply> {
    const outcome = await this.db.transaction(async (tx): Promise<AgentOutcome | undefined> => {
      if (!(await this.claim(tx, job, requestId, "knowledge_link"))) {
        return undefined;
      }
      const result = fromKnowledge(await this.knowledge.link(tx, job, input));
      await this.complete(tx, job.id, requestId, result);
      return result;
    });
    if (outcome === undefined) {
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    if (outcome.ok) {
      await this.knowledge.announce(job.projectId);
    }
    return outcome;
  }

  /** `knowledge_flag` (knowledge maintenance): marks an approved entry as probably outdated; stored once per request. */
  private async knowledgeFlag(job: OwnedJob, requestId: string, input: KnowledgeFlagInput): Promise<Reply> {
    const outcome = await this.db.transaction(async (tx): Promise<AgentOutcome | undefined> => {
      if (!(await this.claim(tx, job, requestId, "knowledge_flag"))) {
        return undefined;
      }
      const result = fromKnowledge(await this.documents.flag(tx, job, input));
      await this.complete(tx, job.id, requestId, result);
      return result;
    });
    if (outcome === undefined) {
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    if (outcome.ok) {
      await this.knowledge.announce(job.projectId);
    }
    return outcome;
  }

  private async askHuman(job: OwnedJob, requestId: string, input: AskHumanInput): Promise<Reply> {
    const body = input.mention === undefined ? input.question : `@${input.mention} ${input.question}`;
    return this.openQuestion(job, requestId, "ask_human", body, { options: input.options ?? [], recommended: input.recommended ?? null, review: null });
  }

  /** `report_blocked`: remembers the reason; the run then ends as failed (`JobsService`). */
  private async reportBlocked(job: OwnedJob, requestId: string, input: ReportBlockedInput): Promise<Reply> {
    return this.db.transaction(async (tx) => {
      if (!(await this.claim(tx, job, requestId, "report_blocked"))) {
        return undefined;
      }
      await tx.update(jobs).set({ blockedReason: input.reason }).where(eq(jobs.id, job.id));
      const outcome: AgentOutcome = { ok: true, result: { tool: "report_blocked" } };
      await this.complete(tx, job.id, requestId, outcome);
      return outcome;
    });
  }

  /**
   * `request_review`: shows images from Files next to the reference's images as a review card (thread and main chat).
   * The agent waits for the verdicts like for a question.
   */
  private async requestReview(job: OwnedJob, requestId: string, input: RequestReviewInput): Promise<Reply> {
    if (!(await this.harness.isEnabled(job.projectId, "scratchpad"))) {
      return failure("Files is switched off in this project; a review needs the images in Files.");
    }
    const images: ProjectFile[] = [];
    for (const path of input.images) {
      const file = await this.files.findByPath(job.projectId, path);
      if (file === undefined) {
        return failure(`There is no file "${path}" in Files. Put the image there with write_file first.`);
      }
      if (!REFERENCE_IMAGE_TYPES.includes(file.mimeType)) {
        return failure(`"${path}" is not an image (PNG, JPEG, GIF or WebP).`);
      }
      images.push(file);
    }
    let reference: ImageReview["reference"] = null;
    if (input.reference !== undefined) {
      const all = await this.references.list(job.projectId);
      const found = findReference(all, input.reference);
      if (found?.sheet === null || found?.sheet === undefined) {
        const known = all.filter((entry) => entry.sheet !== null).map((entry) => entry.slug);
        return failure(`There is no usable reference "${input.reference}". ${known.length === 0 ? "The project has no references." : `Known: ${known.join(", ")}.`}`);
      }
      reference = { slug: found.slug, name: found.sheet.name, images: found.images };
    }
    const count = images.length === 1 ? "1 image" : `${String(images.length)} images`;
    const body = input.note === "" ? `Please review ${count}${reference === null ? "" : ` against the reference "${reference.name}"`}.` : input.note;
    return this.openQuestion(job, requestId, "request_review", body, { options: [], recommended: null, review: { reference, images } });
  }

  /** Opens a question (or review) in the thread and its copy in the main chat; the job waits for the answer. */
  private async openQuestion(
    job: OwnedJob,
    requestId: string,
    tool: "ask_human" | "request_review",
    body: string,
    extra: { readonly options: QuestionOption[]; readonly recommended: number | null; readonly review: Pick<ImageReview, "reference" | "images"> | null },
  ): Promise<Reply> {
    const resolved = await this.mentions.resolve(job.workspaceId, job.projectId, body);
    const created = await this.db.transaction(async (tx): Promise<{ notes: ChatMessageRow[]; blocked: AgentOutcome | undefined } | undefined> => {
      if (!(await this.claim(tx, job, requestId, tool))) {
        return undefined;
      }
      const [open] = await tx
        .select({ id: agentQuestions.id })
        .from(agentQuestions)
        .where(and(eq(agentQuestions.jobId, job.id), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)))
        .limit(1);
      if (open !== undefined) {
        const blocked = failure("A question is already waiting for an answer. Please wait until it is answered.");
        await this.complete(tx, job.id, requestId, blocked);
        return { notes: [], blocked };
      }
      // The last question is answered, but the answer is held back until the runner has a free slot. An agent that read
      // the answer in the thread may already be asking the next question.
      const [held] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(and(eq(jobs.id, job.id), eq(jobs.status, "waiting_for_input"), isNotNull(jobs.resumeRequestId)))
        .limit(1);
      if (held !== undefined) {
        const blocked = failure(
          "Your last question is answered, but this job still waits for a free slot because other jobs are running. This is not a server error. Wait until the waiting call returns the answer, then ask again; do not ask in the thread instead.",
        );
        await this.complete(tx, job.id, requestId, blocked);
        return { notes: [], blocked };
      }
      const message = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
        kind: "agent",
        authorAgentId: job.agentId ?? undefined,
        body,
        mentions: resolved.mentions,
        jobId: job.id,
      });
      // The copy in the main channel of the chat the task came from: humans see the question where they work and
      // can answer it there.
      const mirror = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: null,
        chatId: job.chatId,
        kind: "agent",
        authorAgentId: job.agentId ?? undefined,
        body,
        mentions: resolved.mentions,
        jobId: job.id,
      });
      await tx.insert(agentQuestions).values({
        jobId: job.id,
        requestId,
        messageId: message.id,
        mainMessageId: mirror.id,
        options: extra.options,
        recommended: extra.recommended,
        review: extra.review,
      });
      const moved = await tx
        .update(jobs)
        .set({ status: "waiting_for_input" })
        .where(and(eq(jobs.id, job.id), eq(jobs.status, "running")))
        .returning({ id: jobs.id });
      if (moved.length === 0) {
        throw new Error("The job is no longer in the status \"running\".");
      }
      const note = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
        kind: "job_status",
        body: tool === "request_review" ? `Job #${String(job.number)} is waiting for a review.` : `Job #${String(job.number)} is waiting for an answer.`,
        jobId: job.id,
      });
      return { notes: [message, mirror, note], blocked: undefined };
    });
    if (created === undefined) {
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    await this.chat.announce(created.notes);
    await this.pubsub.publish({ type: "jobUpdated", projectId: job.projectId, jobId: job.id });
    return created.blocked;
  }

  private async readMessages(job: OwnedJob, input: ReadMessagesInput): Promise<Reply> {
    if (input.mentionsMe && job.agentId === null) {
      return ok({ tool: "read_messages", messages: [], nextCursor: null });
    }
    const mentionsAgentId = input.mentionsMe ? (job.agentId ?? undefined) : undefined;
    const page = await this.chat.page(
      input.scope === "thread"
        ? { projectId: job.projectId, threadId: job.threadRootMessageId, mentionsAgentId }
        : { projectId: job.projectId, threadId: null, chatId: job.chatId, mentionsAgentId },
      { before: input.before, limit: input.limit },
    );
    const result: ReadMessagesResult = { tool: "read_messages", messages: page.messages, nextCursor: page.nextCursor };
    return ok(result);
  }

  /**
   * Executes an action; an unexpected error is reported to Claude as an error answer instead of closing the host's
   * connection. The error is logged.
   */
  private async guarded(job: OwnedJob, request: AgentRequestMessage, action: () => Promise<Reply>): Promise<AgentResponseMessage | undefined> {
    try {
      return this.reply(job.id, request.requestId, await action());
    } catch (error: unknown) {
      this.logger.error(`Tool ${request.call.tool} failed: ${errorText(error)}`);
      return this.reply(job.id, request.requestId, failure("The hello-orca server could not execute the call. Please try again."));
    }
  }

  /** Creates the request; `false` if it already exists (retry). */
  private async claim(tx: Transaction, job: OwnedJob, requestId: string, tool: AgentRequestRow["tool"]): Promise<boolean> {
    const rows = await tx
      .insert(agentRequests)
      .values({ jobId: job.id, requestId, tool })
      .onConflictDoNothing({ target: [agentRequests.jobId, agentRequests.requestId] })
      .returning({ requestId: agentRequests.requestId });
    return rows.length > 0;
  }

  private async complete(tx: Transaction, jobId: string, requestId: string, outcome: AgentOutcome): Promise<void> {
    await tx
      .update(agentRequests)
      .set({ outcome, completedAt: new Date() })
      .where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, requestId)));
  }

  /** The stored result: `undefined` if the request is unknown; `{outcome: undefined}` while it is open. */
  private async storedOutcome(jobId: string, requestId: string): Promise<{ outcome: AgentOutcome | undefined } | undefined> {
    const [row] = await this.db
      .select()
      .from(agentRequests)
      .where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, requestId)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    const [job] = await this.db.select({ status: jobs.status, resumeRequestId: jobs.resumeRequestId }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
    // An answer that waits for a free slot is not handed out yet, also not to a retry after a reconnect.
    if (job?.status === "waiting_for_input" && job.resumeRequestId === requestId) {
      return { outcome: undefined };
    }
    return { outcome: row.outcome === null ? undefined : AgentOutcome.parse(row.outcome) };
  }

  /** The job if its runner is on this host; otherwise `undefined` (requests of foreign or finished jobs are rejected). */
  private async ownedJob(hostId: string, jobId: string): Promise<OwnedJob | undefined> {
    const [row] = await this.db
      .select({ job: jobs, workspaceId: projects.workspaceId })
      .from(jobs)
      .innerJoin(runners, eq(runners.id, jobs.runnerId))
      .innerJoin(projects, eq(projects.id, jobs.projectId))
      .where(and(eq(jobs.id, jobId), eq(runners.hostId, hostId)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    return {
      id: row.job.id,
      number: row.job.number,
      status: row.job.status,
      projectId: row.job.projectId,
      workspaceId: row.workspaceId,
      agentId: row.job.agentId,
      threadRootMessageId: row.job.threadRootMessageId,
      chatId: row.job.chatId,
    };
  }

  private reply(jobId: string, requestId: string, outcome: AgentOutcome | undefined): AgentResponseMessage | undefined {
    return outcome === undefined ? undefined : { type: "agentResponse", jobId, requestId, outcome };
  }
}

/**
 * Which open question a free reply in the thread answers (newest first in `rows`): the one of the sub-task the human
 * replied in, else the one whose job number the text names as "#N" (exactly one), else the only one; otherwise none.
 */
export function pickQuestion<T extends { readonly job: Pick<JobRow, "number" | "threadRootMessageId"> }>(rows: readonly T[], focusRootId: string, text: string): T | undefined {
  const focused = rows.find((row) => row.job.threadRootMessageId === focusRootId);
  if (focused !== undefined) {
    return focused;
  }
  const named = new Set([...text.matchAll(/(?<![\w#])#(\d{1,7})\b/g)].map((match) => Number(match[1])));
  const byNumber = rows.filter((row) => named.has(row.job.number));
  if (new Set(byNumber.map((row) => row.job.number)).size === 1) {
    return byNumber[0];
  }
  return new Set(rows.map((row) => row.job.number)).size === 1 ? rows[0] : undefined;
}

/** Note in the thread when a reply could not be assigned to one of several waiting jobs. */
export function ambiguousAnswerText(waiting: readonly WaitingJob[]): string {
  const numbers = [...new Map(waiting.map((job) => [job.number, job])).values()];
  const list = numbers.map((job) => `#${String(job.number)} (${job.agentName}, ${job.review ? "review" : "question"})`).join(", ");
  const example = numbers[0] === undefined ? "#1" : `#${String(numbers[0].number)}`;
  return `Several jobs are waiting for you here: ${list}. Your message was not passed on, so that it does not reach the wrong job. Answer on the card of the job you mean, reply inside its step, or write its number, e.g. "${example} looks good".`;
}

/** The messages a question is attached to: in the thread and, if present, the copy in the main chat. */
function questionMessageIdsOf(question: Pick<AgentQuestionRow, "messageId" | "mainMessageId">): string[] {
  return question.mainMessageId === null ? [question.messageId] : [question.messageId, question.mainMessageId];
}

/** The result of a knowledge tool as the outcome of a tool call. */
function fromKnowledge(outcome: KnowledgeToolOutcome): AgentOutcome {
  return outcome.ok ? { ok: true, result: outcome.result } : failure(outcome.error);
}

/**
 * What the knowledge base learns from an image review with rejected images: the reasons the human wrote. Without any
 * reason there is nothing to learn from. Applies only to reviews answered with verdicts.
 */
function reviewFeedback(job: Pick<JobRow, "projectId" | "number">, questionId: string, review: NonNullable<AgentQuestionRow["review"]>, input: AnswerInput): KnowledgeFeedback | undefined {
  const verdicts = input.verdicts ?? [];
  const rejected = review.images.flatMap((image, index) => {
    const verdict = verdicts[index];
    return verdict === undefined || verdict.approved ? [] : [{ path: image.path, comment: verdict.comment.trim() }];
  });
  if (rejected.length === 0) {
    return undefined;
  }
  const overall = input.text?.trim() ?? "";
  const text = [...rejected.map((image) => image.comment), overall].filter((part) => part !== "").join(" ");
  if (text === "") {
    return undefined;
  }
  const against = review.reference === null ? "" : ` against the reference "${review.reference.name}" (${review.reference.slug})`;
  return {
    projectId: job.projectId,
    text,
    ref: `review:${questionId}`,
    context: `Image review in job #${String(job.number)} rejected ${rejected.map((image) => (image.comment === "" ? image.path : `${image.path} (${image.comment})`)).join("; ")}${against}.`,
  };
}

function ok(result: AgentToolResult): AgentOutcome {
  return { ok: true, result };
}

function failure(error: string): AgentOutcome {
  return { ok: false, error };
}

function statusLabel(status: JobStatus): string {
  switch (status) {
    case "queued":
      return "queued";
    case "assigned":
      return "assigned";
    case "running":
      return "running";
    case "waiting_for_input":
      return "waiting for answer";
    case "succeeded":
      return "succeeded";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** History entry of a reference for an answered review against it: how many images passed and why others did not. */
function reviewHistoryEntry(paths: readonly string[], input: AnswerInput, jobNumber: number): ReferenceHistoryEntry {
  const comment = input.text === null || input.text === "" ? "" : ` Comment: ${input.text}`;
  const head = `Job #${String(jobNumber)}:`;
  if (input.verdicts === null) {
    return { at: new Date().toISOString(), by: input.authorName ?? "", kind: "review", text: `${head} answered in words.${comment}`.slice(0, 1000) };
  }
  const verdicts = input.verdicts;
  const approved = verdicts.filter((verdict) => verdict.approved).length;
  const rejected = paths.flatMap((path, index) => {
    const verdict = verdicts[index];
    return verdict === undefined || verdict.approved ? [] : [`${path}${verdict.comment === "" ? "" : ` (${verdict.comment})`}`];
  });
  const text = `${head} ${String(approved)} of ${String(paths.length)} images approved.${rejected.length === 0 ? "" : ` Rejected: ${rejected.join("; ")}.`}${comment}`;
  return { at: new Date().toISOString(), by: input.authorName ?? "", kind: "review", text: text.slice(0, 1000) };
}
