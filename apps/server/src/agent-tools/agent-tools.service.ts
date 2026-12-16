import { Inject, Injectable, Logger } from "@nestjs/common";
import {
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
} from "@orca/protocol";
import { and, eq, isNull } from "drizzle-orm";
import { BoardService } from "../board/board.service.js";
import { ChatService } from "../chat/chat.service.js";
import { MentionsService } from "../chat/mentions.service.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type AgentQuestionRow, type AgentRequestRow, agentQuestions, agentRequests, type ChatMessageRow, type JobRow, jobs, messageAttachments, projects, runners } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";

/** Status, in denen der Agent Werkzeuge aufrufen darf (FR-MCP-02/03/05). */
const LIVE_STATUSES: readonly JobStatus[] = ["running", "waiting_for_input"];

/** Ein Job, dessen Runner auf dem anfragenden Host liegt. */
interface OwnedJob {
  readonly id: string;
  readonly number: number;
  readonly status: JobStatus;
  readonly projectId: string;
  readonly workspaceId: string;
  readonly agentId: string | null;
  readonly threadRootMessageId: string;
  /** Chat des Jobs (`null` = Hauptchat); `read_messages` mit `scope: "main"` liest dessen Verlauf. */
  readonly chatId: string | null;
}

/** Was nach dem Commit einer Antwort eines Menschen zu melden ist (FR-MCP-03). */
export interface AnswerEffects {
  readonly projectId: string;
  readonly jobId: string;
  readonly jobNumber: number;
  /** Die Frage im Thread und ihre Kopie im Hauptchat. */
  readonly questionMessageIds: readonly string[];
  readonly requestId: string;
  /** Der Host des Runners; `undefined`, wenn der Job gerade keinem Runner zugeordnet ist. */
  readonly hostId: string | undefined;
  readonly notes: readonly ChatMessageRow[];
}

/** Woran eine geschlossene Frage hängt, damit der Host die Antwort des Servers zustellen kann. */
interface ClosedQuestion {
  readonly requestId: string;
  readonly messageIds: readonly string[];
}

/** Ergebnis einer Anfrage, bevor sie als Nachricht verschickt wird; `undefined`: noch keine Antwort (offene Frage). */
type Reply = AgentOutcome | undefined;

/**
 * Werkzeuge des Runner-MCP (FR-MCP-02/03/05): Ein Host leitet die Aufrufe eines Jobs weiter, der Server führt sie aus.
 *
 * Jeder Aufruf ist über (Job, Anfrage) dedupliziert: Ein Wiederholen nach einem Reconnect liefert das gespeicherte
 * Ergebnis, erzeugt aber keine zweite Nachricht. Eine Frage (`ask_human`) bleibt offen, bis ein Mensch im Thread
 * antwortet; dann geht das Ergebnis an den Host. Offene Fragen werden geschlossen, sobald der Job endet.
 */
@Injectable()
export class AgentToolsService {
  private readonly logger = new Logger("AgentTools");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly chat: ChatService,
    private readonly mentions: MentionsService,
    private readonly board: BoardService,
  ) {}

  /**
   * Verarbeitet einen Werkzeugaufruf eines Hosts. Liefert die Antwort, die jetzt an den Host geht; `undefined`, wenn
   * die Anfrage eine offene Frage ist (die Antwort folgt, sobald ein Mensch geantwortet hat).
   */
  async handle(hostId: string, request: AgentRequestMessage): Promise<AgentResponseMessage | undefined> {
    const job = await this.ownedJob(hostId, request.jobId);
    if (job === undefined) {
      return this.reply(request.jobId, request.requestId, failure("Der Job ist auf diesem Host nicht aktiv."));
    }
    const call = request.call;
    if (call.tool === "request_job" || call.tool === "propose_plan" || call.tool === "retry_job" || call.tool === "release_job" || call.tool === "close_job" || call.tool === "close_plan" || call.tool === "merge_change_set" || call.tool === "memory_write") {
      // Diese Werkzeuge verarbeitet `CoordinatorToolsService`; der Host-Gateway leitet sie dorthin.
      return this.reply(job.id, request.requestId, failure("Dieses Werkzeug ist hier nicht verfügbar."));
    }
    if (call.tool === "read_messages") {
      // Lesen ändert nichts und wird nicht gespeichert; ein Wiederholen liefert denselben Verlauf.
      return this.guarded(job, request, () => this.readMessages(job, call.input));
    }
    const stored = await this.storedOutcome(job.id, request.requestId);
    if (stored !== undefined) {
      return stored.outcome === undefined ? undefined : this.reply(job.id, request.requestId, stored.outcome);
    }
    if (!LIVE_STATUSES.includes(job.status)) {
      return this.reply(job.id, request.requestId, failure(`Der Job läuft nicht mehr (Status: ${statusLabel(job.status)}).`));
    }
    if (call.tool === "post_message") {
      return this.guarded(job, request, () => this.postMessage(job, request.requestId, call.input));
    }
    if (call.tool === "post_image") {
      return this.guarded(job, request, () => this.postImage(job, request.requestId, call.input));
    }
    return this.guarded(job, request, () => this.askHuman(job, request.requestId, call.input));
  }

  /** Das gespeicherte Ergebnis einer Anfrage, sobald es vorliegt (nach einer Antwort eines Menschen oder sofort). */
  async outcomeMessage(hostId: string, jobId: string, requestId: string): Promise<AgentResponseMessage | undefined> {
    const job = await this.ownedJob(hostId, jobId);
    if (job === undefined) {
      return undefined;
    }
    const stored = await this.storedOutcome(job.id, requestId);
    return stored?.outcome === undefined ? undefined : this.reply(job.id, requestId, stored.outcome);
  }

  /**
   * Eine Nachricht eines Menschen im Thread eines Jobs beantwortet die offene Frage (FR-MCP-03). Läuft im selben
   * Transaktionskontext wie das Speichern der Nachricht. `undefined`, wenn keine Frage offen ist.
   */
  async answerOpenQuestion(
    tx: Transaction,
    input: {
      readonly projectId: string;
      readonly threadId: string;
      readonly answer: ChatMessageRow;
      readonly authorName: string | null;
      /** Antworttext für den Agent; ohne Angabe der Text der Nachricht (mit Dateien ergänzt um deren Pfade). */
      readonly answerText?: string | undefined;
    },
  ): Promise<AnswerEffects | undefined> {
    const [row] = await tx
      .select({ question: agentQuestions, job: jobs, hostId: runners.hostId })
      .from(agentQuestions)
      .innerJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(jobs.threadRootMessageId, input.threadId), eq(jobs.projectId, input.projectId), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    return this.applyAnswer(tx, row, {
      answer: input.answer,
      authorName: input.authorName,
      agentText: input.answerText ?? input.answer.body,
      choice: null,
      text: input.answer.body,
    });
  }

  /**
   * Beantwortet eine bestimmte Frage, im Hauptchat oder im Thread über ihre Karte gewählt (Option und/oder freier Text).
   * `answer` ist die Antwort-Nachricht im Thread des Jobs, im selben Transaktionskontext gespeichert. `undefined`, wenn
   * die Frage inzwischen beantwortet oder geschlossen ist (dann wird die Transaktion verworfen).
   */
  async answerQuestion(
    tx: Transaction,
    questionId: string,
    input: { readonly answer: ChatMessageRow; readonly authorName: string | null; readonly agentText: string; readonly choice: number | null; readonly text: string | null },
  ): Promise<AnswerEffects | undefined> {
    const [row] = await tx
      .select({ question: agentQuestions, job: jobs, hostId: runners.hostId })
      .from(agentQuestions)
      .innerJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .leftJoin(runners, eq(runners.id, jobs.runnerId))
      .where(and(eq(agentQuestions.id, questionId), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)))
      .limit(1);
    return row === undefined ? undefined : this.applyAnswer(tx, row, input);
  }

  /** Setzt die Frage auf beantwortet, legt das Ergebnis für den Agent ab und lässt den Job weiterlaufen. */
  private async applyAnswer(
    tx: Transaction,
    row: { readonly question: AgentQuestionRow; readonly job: JobRow; readonly hostId: string | null },
    input: { readonly answer: ChatMessageRow; readonly authorName: string | null; readonly agentText: string; readonly choice: number | null; readonly text: string | null },
  ): Promise<AnswerEffects | undefined> {
    const answered = await tx
      .update(agentQuestions)
      .set({
        answeredMessageId: input.answer.id,
        answeredAt: new Date(),
        answerChoice: input.choice,
        answerText: input.text === null || input.text === "" ? null : input.text,
        answeredByName: input.authorName,
      })
      .where(and(eq(agentQuestions.id, row.question.id), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)))
      .returning({ id: agentQuestions.id });
    if (answered.length === 0) {
      return undefined;
    }
    const outcome: AgentOutcome = {
      ok: true,
      result: { tool: "ask_human", messageId: input.answer.id, answer: input.agentText, author: input.authorName, choice: input.choice },
    };
    await tx
      .update(agentRequests)
      .set({ outcome, completedAt: new Date() })
      .where(and(eq(agentRequests.jobId, row.job.id), eq(agentRequests.requestId, row.question.requestId)));
    await tx
      .update(jobs)
      .set({ status: "running" })
      .where(and(eq(jobs.id, row.job.id), eq(jobs.status, "waiting_for_input")));
    const note = await this.chat.insert(tx, {
      projectId: row.job.projectId,
      threadId: row.job.threadRootMessageId,
      kind: "job_status",
      body: `Antwort erhalten: Job #${String(row.job.number)} läuft weiter.`,
      jobId: row.job.id,
    });
    return {
      projectId: row.job.projectId,
      jobId: row.job.id,
      jobNumber: row.job.number,
      questionMessageIds: questionMessageIdsOf(row.question),
      requestId: row.question.requestId,
      hostId: row.hostId ?? undefined,
      notes: [note],
    };
  }

  /** Nach dem Commit einer Antwort: Nachrichten melden, die Frage (Thread und Hauptchat) neu zeigen, Job und Host benachrichtigen. */
  async announceAnswer(effects: AnswerEffects): Promise<void> {
    await this.chat.announce(effects.notes);
    await this.chat.announceUpdated(effects.questionMessageIds.map((id) => ({ id, projectId: effects.projectId })));
    await this.pubsub.publish({ type: "jobUpdated", projectId: effects.projectId, jobId: effects.jobId });
    if (effects.hostId !== undefined) {
      await this.pubsub.publish({ type: "hostAgentResponse", hostId: effects.hostId, jobId: effects.jobId, requestId: effects.requestId });
    }
  }

  /**
   * Schliesst alle offenen Fragen eines Jobs (Abbruch, Ende, Zeitlimit, Runner weg). Der Host bekommt je Frage eine
   * Fehlerantwort, damit Claude nicht ewig wartet.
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
      // Doppelt zugestellt: die gespeicherte Antwort gilt.
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    await this.chat.announce([outcome.message]);
    return outcome.outcome;
  }

  /** Speichert ein Bild als Agent-Nachricht. Die Bytes liegen nur in `message_attachments`, nie im gespeicherten Ergebnis. */
  private async postImage(job: OwnedJob, requestId: string, input: PostImageInput): Promise<Reply> {
    const data = Buffer.from(input.data, "base64");
    if (data.byteLength === 0 || data.byteLength > IMAGE_MAX_BYTES) {
      return failure(`Das Bild ist leer oder grösser als ${String(IMAGE_MAX_BYTES / 1024 / 1024)} MB.`);
    }
    // Der Typ gilt nur, wenn die Bytes ihn bestätigen; die Angabe des Aufrufers allein genügt nicht.
    if (detectImageType(data) !== input.mimeType) {
      return failure("Die Datei ist kein gültiges Bild (PNG, JPEG, GIF oder WebP).");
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
        throw new Error("Bild nicht gespeichert.");
      }
      const result: AgentOutcome = { ok: true, result: { tool: "post_image", messageId: message.id, attachmentId: attachment.id } };
      await this.complete(tx, job.id, requestId, result);
      return { message, outcome: result };
    });
    if (outcome === undefined) {
      return (await this.storedOutcome(job.id, requestId))?.outcome;
    }
    await this.chat.announce([outcome.message]);
    // Grafische Ergebnisse gehören auch aufs Board, damit Menschen und Agents dort daran weiterarbeiten können.
    try {
      await this.board.placeJobImage(job.projectId, job.id, { fileName: withImageExtension(input.fileName, input.mimeType), bytes: data, caption: input.caption });
    } catch (error: unknown) {
      this.logger.warn(`Bild von Job ${String(job.number)} nicht aufs Board gelegt: ${error instanceof Error ? error.message : String(error)}`);
    }
    return outcome.outcome;
  }

  private async askHuman(job: OwnedJob, requestId: string, input: AskHumanInput): Promise<Reply> {
    const body = input.mention === undefined ? input.question : `@${input.mention} ${input.question}`;
    const resolved = await this.mentions.resolve(job.workspaceId, job.projectId, body);
    const created = await this.db.transaction(async (tx): Promise<{ notes: ChatMessageRow[]; blocked: AgentOutcome | undefined } | undefined> => {
      if (!(await this.claim(tx, job, requestId, "ask_human"))) {
        return undefined;
      }
      const [open] = await tx
        .select({ id: agentQuestions.id })
        .from(agentQuestions)
        .where(and(eq(agentQuestions.jobId, job.id), isNull(agentQuestions.answeredAt), isNull(agentQuestions.closedAt)))
        .limit(1);
      if (open !== undefined) {
        const blocked = failure("Es wartet bereits eine Frage auf Antwort. Bitte warte, bis sie beantwortet ist.");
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
      // Die Kopie im Hauptkanal des Chats, aus dem der Auftrag kam: Menschen sehen die Frage dort, wo sie arbeiten, und
      // können sie dort beantworten.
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
        options: input.options ?? [],
        recommended: input.recommended ?? null,
      });
      const moved = await tx
        .update(jobs)
        .set({ status: "waiting_for_input" })
        .where(and(eq(jobs.id, job.id), eq(jobs.status, "running")))
        .returning({ id: jobs.id });
      if (moved.length === 0) {
        throw new Error("Der Job ist nicht mehr im Status «läuft».");
      }
      const note = await this.chat.insert(tx, {
        projectId: job.projectId,
        threadId: job.threadRootMessageId,
        kind: "job_status",
        body: `Job #${String(job.number)} wartet auf eine Antwort.`,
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
   * Führt eine Aktion aus; ein unerwarteter Fehler wird der Claude als Fehlerantwort gemeldet, statt die Verbindung
   * des Hosts zu schliessen. Der Fehler wird protokolliert.
   */
  private async guarded(job: OwnedJob, request: AgentRequestMessage, action: () => Promise<Reply>): Promise<AgentResponseMessage | undefined> {
    try {
      return this.reply(job.id, request.requestId, await action());
    } catch (error: unknown) {
      this.logger.error(`Werkzeug ${request.call.tool} fehlgeschlagen: ${errorText(error)}`);
      return this.reply(job.id, request.requestId, failure("Der hello-orca-Server konnte den Aufruf nicht ausführen. Bitte erneut versuchen."));
    }
  }

  /** Legt die Anfrage an; `false`, wenn sie schon existiert (Wiederholung). */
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

  /** Das gespeicherte Ergebnis: `undefined`, wenn die Anfrage unbekannt ist; `{outcome: undefined}`, solange sie offen ist. */
  private async storedOutcome(jobId: string, requestId: string): Promise<{ outcome: AgentOutcome | undefined } | undefined> {
    const [row] = await this.db
      .select()
      .from(agentRequests)
      .where(and(eq(agentRequests.jobId, jobId), eq(agentRequests.requestId, requestId)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    return { outcome: row.outcome === null ? undefined : AgentOutcome.parse(row.outcome) };
  }

  /** Der Job, wenn sein Runner auf diesem Host liegt; sonst `undefined` (Anfragen fremder oder beendeter Jobs werden abgewiesen). */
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

/** Die Nachrichten, an denen eine Frage steht: im Thread und, sofern vorhanden, die Kopie im Hauptchat. */
function questionMessageIdsOf(question: Pick<AgentQuestionRow, "messageId" | "mainMessageId">): string[] {
  return question.mainMessageId === null ? [question.messageId] : [question.messageId, question.mainMessageId];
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
      return "in der Warteschlange";
    case "assigned":
      return "zugewiesen";
    case "running":
      return "läuft";
    case "waiting_for_input":
      return "wartet auf Antwort";
    case "succeeded":
      return "erfolgreich";
    case "failed":
      return "fehlgeschlagen";
    case "cancelled":
      return "abgebrochen";
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Dateiname mit der Endung, die zum geprüften Bildtyp passt (die Ablage leitet den Typ aus der Endung ab). */
function withImageExtension(fileName: string, mimeType: PostImageInput["mimeType"]): string {
  const extensions: Record<PostImageInput["mimeType"], readonly string[]> = {
    "image/png": [".png"],
    "image/jpeg": [".jpg", ".jpeg"],
    "image/gif": [".gif"],
    "image/webp": [".webp"],
  };
  const allowed = extensions[mimeType];
  return allowed.some((extension) => fileName.toLowerCase().endsWith(extension)) ? fileName : `${fileName}${allowed[0] ?? ""}`;
}
