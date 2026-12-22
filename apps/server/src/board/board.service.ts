import { randomUUID } from "node:crypto";
import { imageSize } from "image-size";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  applyBoardPatch,
  BOARD_ELEMENTS_MAX,
  boardSelectionSummary,
  BOARD_EVENTS_RECENT,
  BOARD_KIND_LABELS,
  boardMentionKey,
  BOARD_REPLIES_MAX,
  BOARDS_MAX,
  DEFAULT_BOARD_NAME,
  type BoardAction,
  type BoardChangesResponse,
  type BoardElement,
  type BoardElementData,
  type BoardEvent,
  type BoardOp,
  type BoardOpsResponse,
  type AgentBoardOp,
  type BoardRegion,
  type BoardResponse,
  type BoardSummary,
  type FileAuthor,
} from "@orca/protocol";
import { and, asc, count, desc, eq, gt, inArray, max, min, sql } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type BoardElementRow, boardElements, type BoardEventRow, boardEvents, type BoardRow, boards, projectFiles, projects, users } from "../db/schema.js";
import { type FileJob, FilesService } from "../files/files.service.js";
import { boardSvg, renderPng, viewRegion } from "./board-image.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import { KnowledgeService } from "../knowledge/knowledge.service.js";

/** Who changes the board: a human (web UI) or a job's agent (via the host). */
export type BoardWriter = { readonly kind: "user"; readonly userId: string } | { readonly kind: "agent"; readonly job: FileJob };

/**
 * Boards of a project (`boards`, at least one: the oldest is the default board): elements in `board_elements`, every
 * change as an event in `board_events`. The highest `seq` of a board is its version. Operations of one request apply
 * together (one transaction); the board's row is locked in the process so that `seq` stays gapless and unique.
 */
@Injectable()
export class BoardService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly files: FilesService,
    private readonly knowledge: KnowledgeService,
  ) {}

  // ---------------------------------------------------------------- Agents (via the host)

  /** Operations of an agent; `add_image` places an image from Files (path) with its aspect ratio. */
  async applyByJob(job: FileJob, selector: string | undefined, ops: readonly AgentBoardOp[]): Promise<BoardOpsResponse> {
    const board = await this.select(job.projectId, selector);
    const resolved: BoardOp[] = [];
    for (const [index, op] of ops.entries()) {
      if (op.op !== "add_image") {
        resolved.push(op);
        continue;
      }
      const file = await this.files.findByPath(job.projectId, op.path);
      if (file === undefined) {
        throw new NotFoundException(`There is no file "${op.path}" in Files (operation ${String(index + 1)}).`);
      }
      if (!file.mimeType.startsWith("image/")) {
        throw new BadRequestException(`"${op.path}" is not an image (operation ${String(index + 1)}).`);
      }
      const natural = await this.naturalSize(job.projectId, file.id);
      const w = op.w ?? Math.min(640, natural.width);
      const h = Math.max(1, Math.round((w * natural.height) / Math.max(1, natural.width)));
      resolved.push({ op: "create", element: { kind: "image", x: op.x, y: op.y, w, h, fileId: file.id, path: file.path } });
    }
    return this.apply(job.projectId, board.id, { kind: "agent", job }, resolved);
  }

  /** The board for an agent's call: the named one; without a name the board of the given elements or the default board. */
  async selectForView(projectId: string, selector: string | undefined, elementIds: readonly string[] | undefined): Promise<BoardRow> {
    if (selector === undefined && elementIds !== undefined && elementIds.length > 0) {
      const [element] = await this.db
        .select({ boardId: boardElements.boardId })
        .from(boardElements)
        .where(and(eq(boardElements.projectId, projectId), inArray(boardElements.id, [...elementIds])))
        .limit(1);
      if (element !== undefined) {
        return this.requireBoard(this.db, projectId, element.boardId);
      }
    }
    return this.select(projectId, selector);
  }

  /** The board an agent names (name case-insensitive, ID, or the key of an `@board:` mention); without a name the default board. */
  async select(projectId: string, selector: string | undefined): Promise<BoardRow> {
    if (selector === undefined) {
      return this.defaultBoard(projectId);
    }
    const all = await this.boardRows(projectId);
    const wanted = selector.trim().toLowerCase();
    const found = all.find((row) => row.id === wanted) ?? all.find((row) => row.name.toLowerCase() === wanted) ?? all.find((row) => boardMentionKey(row.name) === wanted);
    if (found === undefined) {
      throw new NotFoundException(`There is no board "${selector}". Boards: ${all.map((row) => `"${row.name}"`).join(", ")}.`);
    }
    return found;
  }

  /**
   * Context for a task from the board: one sentence for humans ("2 notes, 1 image") and a list for the agent with
   * kind, ID and content of the elements. The server rejects unknown IDs (400).
   */
  async selectionContext(projectId: string, ids: readonly string[]): Promise<{ summary: string; agentNote: string }> {
    const rows = ids.length === 0 ? [] : await this.db.select().from(boardElements).where(and(eq(boardElements.projectId, projectId), inArray(boardElements.id, [...ids])));
    if (rows.length !== ids.length) {
      throw new BadRequestException("An element of the board no longer exists. Please make the selection again.");
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = ids.flatMap((id) => byId.get(id) ?? []);
    const boardIds = [...new Set(ordered.map((row) => row.boardId))];
    const names = boardIds.length === 0 ? [] : await this.db.select({ id: boards.id, name: boards.name }).from(boards).where(inArray(boards.id, boardIds));
    const boardName = new Map(names.map((row) => [row.id, row.name]));
    const lines = ordered.map((row) => `- ${BOARD_KIND_LABELS[row.data.kind]} \`${row.id}\`${describeForAgent(row.data)}`);
    const onlyBoard = boardIds.length === 1 ? boardName.get(boardIds[0] ?? "") : undefined;
    const agentNote = [
      `Context from the board (${String(ordered.length)} selected elements${onlyBoard === undefined ? "" : ` on the board "${onlyBoard}"`}):`,
      ...lines,
      `Look at the selection with mcp__orca__board_view (elementIds: ${JSON.stringify(ids)}) and read details with mcp__orca__board_read. Answer in the thread; change the board with mcp__orca__board_edit only if the human asks you to (e.g. reply to a comment there or place a result there).${onlyBoard === undefined ? "" : ` Pass board: ${JSON.stringify(onlyBoard)} to these tools.`}`,
    ].join("\n");
    return { summary: boardSelectionSummary(ordered.map((row) => row.data.kind)), agentNote };
  }

  /** The board (or a region) as PNG, e.g. so that an agent can look at it. */
  async view(projectId: string, boardId: string, region: BoardRegion | undefined, elementIds: readonly string[] | undefined): Promise<{ png: Buffer; region: BoardRegion; width: number; height: number }> {
    const { elements } = await this.board(boardId);
    const shown = viewRegion(elements, region, elementIds);
    const images = new Map<string, string>();
    let budget = 40 * 1024 * 1024;
    for (const element of elements) {
      if (element.data.kind !== "image" || images.has(element.data.fileId)) {
        continue;
      }
      const file = await this.files.find(projectId, element.data.fileId);
      if (file === undefined || file.sizeBytes > budget) {
        continue;
      }
      const bytes = await this.files.readBytes(projectId, file.id);
      if (bytes !== undefined) {
        budget -= bytes.byteLength;
        images.set(file.id, `data:${file.mimeType};base64,${bytes.toString("base64")}`);
      }
    }
    const rendered = renderPng(boardSvg(elements, shown, images), shown);
    return { ...rendered, region: shown };
  }

  private async naturalSize(projectId: string, fileId: string): Promise<{ width: number; height: number }> {
    const bytes = await this.files.readBytes(projectId, fileId);
    try {
      const size = bytes === undefined ? undefined : imageSize(bytes);
      if (size !== undefined) {
        return { width: size.width, height: size.height };
      }
    } catch {
      // unknown format: default
    }
    return { width: 480, height: 320 };
  }

  // ---------------------------------------------------------------- Humans

  /** The project's boards, oldest first; a project without boards gets its first one here. */
  async listForMember(workspaceId: string, projectId: string): Promise<BoardSummary[]> {
    await requireProject(this.db, workspaceId, projectId);
    return this.summaries(projectId);
  }

  async createForMember(workspaceId: string, projectId: string, name: string): Promise<BoardSummary> {
    await requireProject(this.db, workspaceId, projectId);
    return this.create(projectId, name);
  }

  /** New, empty board; the name must be free in the project. Also used by agents (`board_create`). */
  async create(projectId: string, name: string): Promise<BoardSummary> {
    await this.defaultBoard(projectId);
    const created = await this.db.transaction(async (tx) => {
      await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
      const [total] = await tx.select({ value: count() }).from(boards).where(eq(boards.projectId, projectId));
      if ((total?.value ?? 0) >= BOARDS_MAX) {
        throw new BadRequestException(`A project has at most ${String(BOARDS_MAX)} boards.`);
      }
      await this.requireFreeName(tx, projectId, name, undefined);
      const [row] = await tx.insert(boards).values({ projectId, name }).returning();
      if (row === undefined) {
        throw new Error("Board was not created.");
      }
      return row;
    });
    await this.pubsub.publish({ type: "boardsChanged", projectId });
    return toSummary(created, 0, 0);
  }

  async renameForMember(workspaceId: string, projectId: string, boardId: string, name: string): Promise<BoardSummary> {
    await requireProject(this.db, workspaceId, projectId);
    await this.db.transaction(async (tx) => {
      await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
      await this.requireBoard(tx, projectId, boardId);
      await this.requireFreeName(tx, projectId, name, boardId);
      await tx.update(boards).set({ name }).where(eq(boards.id, boardId));
    });
    await this.pubsub.publish({ type: "boardsChanged", projectId });
    const summary = (await this.summaries(projectId)).find((entry) => entry.id === boardId);
    if (summary === undefined) {
      throw new NotFoundException("Board not found.");
    }
    return summary;
  }

  /** Deletes a board with its elements and history; images stay in Files. The last board cannot be deleted. */
  async deleteForMember(workspaceId: string, projectId: string, boardId: string): Promise<void> {
    await requireProject(this.db, workspaceId, projectId);
    await this.db.transaction(async (tx) => {
      await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
      await this.requireBoard(tx, projectId, boardId);
      const [total] = await tx.select({ value: count() }).from(boards).where(eq(boards.projectId, projectId));
      if ((total?.value ?? 0) <= 1) {
        throw new ConflictException("The last board of a project cannot be deleted.");
      }
      await tx.delete(boards).where(eq(boards.id, boardId));
    });
    await this.pubsub.publish({ type: "boardsChanged", projectId });
  }

  /** A board for humans; without `boardId` (older clients) the default board. */
  async getForMember(workspaceId: string, projectId: string, boardId: string | undefined): Promise<BoardResponse> {
    return this.board(await this.memberBoard(workspaceId, projectId, boardId));
  }

  async changesForMember(workspaceId: string, projectId: string, boardId: string | undefined, since: number): Promise<BoardChangesResponse> {
    return this.changes(await this.memberBoard(workspaceId, projectId, boardId), since);
  }

  async applyByMember(workspaceId: string, projectId: string, boardId: string | undefined, userId: string, ops: readonly BoardOp[]): Promise<BoardOpsResponse> {
    return this.apply(projectId, await this.memberBoard(workspaceId, projectId, boardId), { kind: "user", userId }, ops);
  }

  private async memberBoard(workspaceId: string, projectId: string, boardId: string | undefined): Promise<string> {
    await requireProject(this.db, workspaceId, projectId);
    if (boardId === undefined) {
      return (await this.defaultBoard(projectId)).id;
    }
    return (await this.requireBoard(this.db, projectId, boardId)).id;
  }

  // ---------------------------------------------------------------- Boards of a project

  /** All boards of the project with number of elements and version, oldest first. */
  async summaries(projectId: string): Promise<BoardSummary[]> {
    await this.defaultBoard(projectId);
    const rows = await this.boardRows(projectId);
    const counts = await this.db
      .select({ boardId: boardElements.boardId, value: count() })
      .from(boardElements)
      .where(eq(boardElements.projectId, projectId))
      .groupBy(boardElements.boardId);
    const versions = await this.db
      .select({ boardId: boardEvents.boardId, value: max(boardEvents.seq) })
      .from(boardEvents)
      .where(eq(boardEvents.projectId, projectId))
      .groupBy(boardEvents.boardId);
    const countOf = new Map(counts.map((row) => [row.boardId, row.value]));
    const versionOf = new Map(versions.map((row) => [row.boardId, row.value ?? 0]));
    return rows.map((row) => toSummary(row, countOf.get(row.id) ?? 0, versionOf.get(row.id) ?? 0));
  }

  /** The project's oldest board; created if the project has none yet. */
  async defaultBoard(projectId: string): Promise<BoardRow> {
    const [first] = await this.boardRows(projectId, 1);
    if (first !== undefined) {
      return first;
    }
    return this.db.transaction(async (tx) => {
      await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
      const [existing] = await tx.select().from(boards).where(eq(boards.projectId, projectId)).orderBy(asc(boards.createdAt), asc(boards.id)).limit(1);
      if (existing !== undefined) {
        return existing;
      }
      const [row] = await tx.insert(boards).values({ projectId, name: DEFAULT_BOARD_NAME }).returning();
      if (row === undefined) {
        throw new Error("Board was not created.");
      }
      return row;
    });
  }

  private boardRows(projectId: string, limit = BOARDS_MAX): Promise<BoardRow[]> {
    return this.db.select().from(boards).where(eq(boards.projectId, projectId)).orderBy(asc(boards.createdAt), asc(boards.id)).limit(limit);
  }

  private async requireBoard(db: Database | Transaction, projectId: string, boardId: string): Promise<BoardRow> {
    const [row] = await db
      .select()
      .from(boards)
      .where(and(eq(boards.id, boardId), eq(boards.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Board not found.");
    }
    return row;
  }

  private async requireFreeName(tx: Transaction, projectId: string, name: string, except: string | undefined): Promise<void> {
    const taken = await tx
      .select({ id: boards.id })
      .from(boards)
      .where(and(eq(boards.projectId, projectId), sql`lower(${boards.name}) = lower(${name})`));
    if (taken.some((row) => row.id !== except)) {
      throw new ConflictException(`A board named "${name}" already exists.`);
    }
  }

  // ---------------------------------------------------------------- Shared (also agents)

  /** The whole board: all elements (by `z`) and the latest history entries. */
  async board(boardId: string): Promise<BoardResponse> {
    const [row] = await this.db.select().from(boards).where(eq(boards.id, boardId)).limit(1);
    if (row === undefined) {
      throw new NotFoundException("Board not found.");
    }
    const rows = await this.db.select().from(boardElements).where(eq(boardElements.boardId, boardId)).orderBy(asc(boardElements.z)).limit(BOARD_ELEMENTS_MAX);
    const events = await this.db.select().from(boardEvents).where(eq(boardEvents.boardId, boardId)).orderBy(desc(boardEvents.seq)).limit(BOARD_EVENTS_RECENT);
    const version = await this.version(this.db, boardId);
    return { board: toSummary(row, rows.length, version), version, elements: rows.map(toElement), events: events.map(toEvent) };
  }

  /** Changes since `since`: changed elements in their current form, deleted IDs, new history entries. */
  async changes(boardId: string, since: number): Promise<BoardChangesResponse> {
    const version = await this.version(this.db, boardId);
    if (since > version) {
      return { version, elements: [], deleted: [], events: [], reset: true };
    }
    if (since === version) {
      return { version, elements: [], deleted: [], events: [], reset: false };
    }
    const touched = await this.db
      .selectDistinct({ elementId: boardEvents.elementId })
      .from(boardEvents)
      .where(and(eq(boardEvents.boardId, boardId), gt(boardEvents.seq, since)));
    if (touched.length > BOARD_ELEMENTS_MAX) {
      return { version, elements: [], deleted: [], events: [], reset: true };
    }
    const ids = touched.map((row) => row.elementId);
    const rows = ids.length === 0 ? [] : await this.db.select().from(boardElements).where(and(eq(boardElements.boardId, boardId), inArray(boardElements.id, ids)));
    const present = new Set(rows.map((row) => row.id));
    const events = await this.db
      .select()
      .from(boardEvents)
      .where(and(eq(boardEvents.boardId, boardId), gt(boardEvents.seq, since)))
      .orderBy(desc(boardEvents.seq))
      .limit(BOARD_EVENTS_RECENT);
    return {
      version,
      elements: rows.sort((a, b) => a.z - b.z).map(toElement),
      deleted: ids.filter((id) => !present.has(id)),
      events: events.map(toEvent),
      reset: false,
    };
  }

  /** Executes operations (all or none) and reports the new version to the project's browsers. */
  async apply(projectId: string, boardId: string, writer: BoardWriter, ops: readonly BoardOp[]): Promise<BoardOpsResponse> {
    const actor = await this.actorOf(writer);
    const result = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: boards.id })
        .from(boards)
        .where(and(eq(boards.id, boardId), eq(boards.projectId, projectId)))
        .for("update");
      if (locked === undefined) {
        throw new NotFoundException("Board not found.");
      }
      const target: BoardTarget = { projectId, boardId };
      let seq = await this.version(tx, boardId);
      const changed = new Map<string, BoardElementRow>();
      const deleted = new Set<string>();
      const now = new Date();
      for (const [index, op] of ops.entries()) {
        const outcome = await this.applyOne(tx, target, actor, op, now, index);
        if (outcome === undefined) {
          continue;
        }
        seq += 1;
        await tx.insert(boardEvents).values({ projectId, boardId, seq, action: outcome.action, elementId: outcome.id, kind: outcome.kind, actor, createdAt: now });
        if (outcome.row === undefined) {
          changed.delete(outcome.id);
          deleted.add(outcome.id);
        } else {
          deleted.delete(outcome.id);
          changed.set(outcome.id, outcome.row);
        }
      }
      if (changed.size > 0 || deleted.size > 0) {
        await tx.update(boards).set({ updatedAt: now }).where(eq(boards.id, boardId));
      }
      return { version: seq, elements: [...changed.values()].map(toElement), deleted: [...deleted] };
    });
    if (result.elements.length > 0 || result.deleted.length > 0) {
      await this.pubsub.publish({ type: "boardChanged", projectId, boardId, version: result.version });
    }
    return result;
  }

  /**
   * Images on boards record the path of their file: after files were moved in Files, their elements get the new path,
   * as events of the person who moved them. Runs in the caller's transaction; pass the result to `publishVersions`
   * after the commit.
   */
  async moveImagePaths(tx: Transaction, projectId: string, userId: string, paths: ReadonlyMap<string, string>): Promise<{ boardId: string; version: number }[]> {
    const find = () => tx.select().from(boardElements).where(and(eq(boardElements.projectId, projectId), eq(boardElements.kind, "image")));
    const isMoved = (row: BoardElementRow): boolean => row.data.kind === "image" && paths.has(row.data.fileId);
    const boardIds = [...new Set((await find()).filter(isMoved).map((row) => row.boardId))].sort();
    if (boardIds.length === 0) {
      return [];
    }
    const actor = await this.actorOf({ kind: "user", userId });
    const now = new Date();
    // The boards are locked first (as in `apply`), then the elements are read again.
    await tx.select({ id: boards.id }).from(boards).where(inArray(boards.id, boardIds)).orderBy(asc(boards.id)).for("update");
    const versions = new Map<string, number>();
    for (const row of await find()) {
      const path = row.data.kind === "image" ? paths.get(row.data.fileId) : undefined;
      if (row.data.kind !== "image" || path === undefined || !boardIds.includes(row.boardId)) {
        continue;
      }
      const seq = (versions.get(row.boardId) ?? (await this.version(tx, row.boardId))) + 1;
      versions.set(row.boardId, seq);
      await tx.update(boardElements).set({ data: { ...row.data, path }, updatedBy: actor, updatedAt: now }).where(eq(boardElements.id, row.id));
      await tx.insert(boardEvents).values({ projectId, boardId: row.boardId, seq, action: "update", elementId: row.id, kind: row.kind, actor, createdAt: now });
    }
    return [...versions].map(([boardId, version]) => ({ boardId, version }));
  }

  /** Reports new board versions to the project's browsers. */
  async publishVersions(projectId: string, versions: readonly { readonly boardId: string; readonly version: number }[]): Promise<void> {
    for (const { boardId, version } of versions) {
      await this.pubsub.publish({ type: "boardChanged", projectId, boardId, version });
    }
  }

  private async applyOne(
    tx: Transaction,
    { projectId, boardId }: BoardTarget,
    actor: FileAuthor,
    op: BoardOp,
    now: Date,
    index: number,
  ): Promise<{ id: string; action: BoardAction; kind: BoardElementRow["kind"]; row: BoardElementRow | undefined } | undefined> {
    switch (op.op) {
      case "create": {
        const id = op.id ?? randomUUID();
        const [existing] = await tx.select({ id: boardElements.id }).from(boardElements).where(eq(boardElements.id, id)).limit(1);
        if (existing !== undefined) {
          throw new ConflictException(`An element with this ID already exists (operation ${String(index + 1)}).`);
        }
        const [total] = await tx.select({ value: count() }).from(boardElements).where(eq(boardElements.boardId, boardId));
        if ((total?.value ?? 0) >= BOARD_ELEMENTS_MAX) {
          throw new BadRequestException(`The board is full (at most ${String(BOARD_ELEMENTS_MAX)} elements).`);
        }
        const data = await this.withKnowledge(projectId, await this.withImagePath(tx, projectId, op.element, index), index);
        const z = (await this.topZ(tx, boardId)) + 1;
        const [row] = await tx
          .insert(boardElements)
          .values({ id, projectId, boardId, kind: data.kind, data, z, createdBy: actor, updatedBy: actor, createdAt: now, updatedAt: now })
          .returning();
        return { id, action: "create", kind: data.kind, row };
      }
      case "update": {
        const current = await this.row(tx, boardId, op.id, index);
        const patched = applyBoardPatch(current.data, op.patch);
        if (!patched.ok) {
          throw new BadRequestException(`${patched.error} (Operation ${String(index + 1)})`);
        }
        const z = op.patch.z === "front" ? (await this.topZ(tx, boardId)) + 1 : op.patch.z === "back" ? (await this.bottomZ(tx, boardId)) - 1 : current.z;
        const [row] = await tx
          .update(boardElements)
          .set({ data: patched.data, z, updatedBy: actor, updatedAt: now })
          .where(eq(boardElements.id, current.id))
          .returning();
        return { id: current.id, action: "update", kind: current.kind, row };
      }
      case "delete": {
        const [row] = await tx
          .delete(boardElements)
          .where(and(eq(boardElements.id, op.id), eq(boardElements.boardId, boardId)))
          .returning();
        // Already deleted (e.g. simultaneously by someone else): nothing to do.
        return row === undefined ? undefined : { id: row.id, action: "delete", kind: row.kind, row: undefined };
      }
      case "reply": {
        const current = await this.row(tx, boardId, op.id, index);
        if (current.data.kind !== "comment") {
          throw new BadRequestException(`Replies are only possible on comments (operation ${String(index + 1)}).`);
        }
        if (current.data.replies.length >= BOARD_REPLIES_MAX) {
          throw new BadRequestException(`The comment already has ${String(BOARD_REPLIES_MAX)} replies.`);
        }
        const replies = [...current.data.replies, { id: randomUUID(), author: actor, text: op.text, createdAt: now.toISOString() }];
        const [row] = await tx
          .update(boardElements)
          .set({ data: { ...current.data, replies }, updatedBy: actor, updatedAt: now })
          .where(eq(boardElements.id, current.id))
          .returning();
        return { id: current.id, action: "reply", kind: "comment", row };
      }
    }
  }

  /**
   * A knowledge card may only point to an entry the project sees (and not to a rejected one); title and kind are taken from the entry,
   * so a card always shows what the entry says now when it is placed.
   */
  private async withKnowledge(projectId: string, data: BoardElementData, index: number): Promise<BoardElementData> {
    if (data.kind !== "knowledge") {
      return data;
    }
    const [project] = await this.db.select({ workspaceId: projects.workspaceId }).from(projects).where(eq(projects.id, projectId)).limit(1);
    const record = project === undefined ? undefined : await this.knowledge.recordWhere(data.entryId, this.knowledge.visibleCondition(this.knowledge.viewerOf(project.workspaceId, projectId)));
    if (record === undefined || record.entry.status === "rejected") {
      throw new BadRequestException(`There is no knowledge entry with this ID that this project may see (operation ${String(index + 1)}).`);
    }
    return { ...data, title: record.entry.title.slice(0, 200), entryKind: record.entry.kind };
  }

  /** An image may only point to a file in this project's Files; the path is recorded too. */
  private async withImagePath(tx: Transaction, projectId: string, data: BoardElementData, index: number): Promise<BoardElementData> {
    if (data.kind !== "image") {
      return data;
    }
    const [file] = await tx
      .select({ path: projectFiles.path, mimeType: projectFiles.mimeType })
      .from(projectFiles)
      .where(and(eq(projectFiles.id, data.fileId), eq(projectFiles.projectId, projectId)))
      .limit(1);
    if (file === undefined) {
      throw new BadRequestException(`The image does not exist in Files (operation ${String(index + 1)}).`);
    }
    if (!file.mimeType.startsWith("image/")) {
      throw new BadRequestException(`"${file.path}" is not an image (operation ${String(index + 1)}).`);
    }
    return { ...data, path: file.path };
  }

  private async row(tx: Transaction, boardId: string, id: string, index: number): Promise<BoardElementRow> {
    const [row] = await tx
      .select()
      .from(boardElements)
      .where(and(eq(boardElements.id, id), eq(boardElements.boardId, boardId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException(`The element ${id} does not exist (operation ${String(index + 1)}).`);
    }
    return row;
  }

  private async topZ(tx: Transaction, boardId: string): Promise<number> {
    const [row] = await tx.select({ value: max(boardElements.z) }).from(boardElements).where(eq(boardElements.boardId, boardId));
    return row?.value ?? 0;
  }

  private async bottomZ(tx: Transaction, boardId: string): Promise<number> {
    const [row] = await tx.select({ value: min(boardElements.z) }).from(boardElements).where(eq(boardElements.boardId, boardId));
    return row?.value ?? 0;
  }

  private async version(db: Database | Transaction, boardId: string): Promise<number> {
    const [row] = await db.select({ value: max(boardEvents.seq) }).from(boardEvents).where(eq(boardEvents.boardId, boardId));
    return row?.value ?? 0;
  }

  private async actorOf(writer: BoardWriter): Promise<FileAuthor> {
    if (writer.kind === "agent") {
      return { kind: "agent", jobId: writer.job.id, jobNumber: writer.job.number, name: writer.job.agentName };
    }
    const [user] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, writer.userId)).limit(1);
    return { kind: "user", userId: writer.userId, name: user?.name ?? "Unknown" };
  }
}

/** Where operations apply. */
interface BoardTarget {
  readonly projectId: string;
  readonly boardId: string;
}

function toSummary(row: BoardRow, elementCount: number, version: number): BoardSummary {
  return { id: row.id, name: row.name, elementCount, version, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

function toElement(row: BoardElementRow): BoardElement {
  return {
    id: row.id,
    z: row.z,
    data: row.data,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toEvent(row: BoardEventRow): BoardEvent {
  return { seq: row.seq, action: row.action, elementId: row.elementId, kind: row.kind, actor: row.actor, createdAt: row.createdAt.toISOString() };
}

/** Content of an element in one line for an agent's task (text shortened). */
function describeForAgent(data: BoardElementData): string {
  const quote = (text: string): string => {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > 400 ? `${flat.slice(0, 400)}…` : flat;
  };
  switch (data.kind) {
    case "note":
    case "text":
      return data.text.trim() === "" ? "" : `: "${quote(data.text)}"`;
    case "comment":
      return `: "${quote(data.text)}"${data.replies.length === 0 ? "" : ` (${String(data.replies.length)} replies)`}`;
    case "image":
      return data.path === null ? "" : ` (Files: \`${data.path}\`)`;
    case "knowledge":
      return `: ${data.entryKind} "${quote(data.title)}" (knowledge entry ${data.entryId})`;
    case "shape":
      return ` (${data.shape})`;
    case "stroke":
      return "";
  }
}

/** Short sentence about a history entry, e.g. "Ada added a note". */
export function describeBoardEvent(event: BoardEvent): string {
  const what = BOARD_KIND_LABELS[event.kind];
  const verb = { create: "added", update: "changed", delete: "deleted", reply: "replied to" }[event.action];
  return `${what} ${verb}`;
}
