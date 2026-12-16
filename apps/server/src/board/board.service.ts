import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { imageSize } from "image-size";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  applyBoardPatch,
  BOARD_ELEMENTS_MAX,
  BOARD_INK,
  boardSelectionSummary,
  BOARD_TEXT_MAX,
  boardImagePath,
  BOARD_EVENTS_RECENT,
  BOARD_KIND_LABELS,
  BOARD_REPLIES_MAX,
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
  type FileAuthor,
  unionBounds,
} from "@orca/protocol";
import { and, asc, count, desc, eq, gt, inArray, max, min } from "drizzle-orm";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type BoardElementRow, boardElements, type BoardEventRow, boardEvents, jobs, projectFiles, projects, users } from "../db/schema.js";
import { type FileJob, FilesService } from "../files/files.service.js";
import { boardSvg, renderPng, viewRegion } from "./board-image.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";

/** Width of an image that an agent shows in the chat and that also lands on the board. */
const BOARD_AGENT_IMAGE_WIDTH = 480;
/** Distance to the board's existing content. */
const BOARD_AGENT_IMAGE_GAP = 80;

/** Who changes the board: a human (web UI) or a job's agent (via the host). */
export type BoardWriter = { readonly kind: "user"; readonly userId: string } | { readonly kind: "agent"; readonly job: FileJob };

/**
 * Board of a project: elements in `board_elements`, every change as an event in `board_events`. The
 * highest `seq` of a project is the board's version. Operations of one request apply together (one transaction);
 * the project's row is locked in the process so that `seq` stays gapless and unique.
 */
@Injectable()
export class BoardService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
    private readonly files: FilesService,
  ) {}

  // ---------------------------------------------------------------- Agents (via the host)

  /** Operations of an agent; `add_image` places an image from Files (path) with its aspect ratio. */
  async applyByJob(job: FileJob, ops: readonly AgentBoardOp[]): Promise<BoardOpsResponse> {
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
    return this.apply(job.projectId, { kind: "agent", job }, resolved);
  }

  /**
   * Also places an image that an agent shows in the chat (`post_image`) on the board: bytes into Files under `board/…`,
   * the image to the right of the existing content, the caption as text below it. That way people can keep
   * thinking together there.
   */
  async placeJobImage(projectId: string, jobId: string, image: { fileName: string; bytes: Buffer; caption: string | undefined }): Promise<BoardOpsResponse> {
    const [row] = await this.db
      .select({ id: jobs.id, number: jobs.number, projectId: jobs.projectId, agentName: jobs.agentName })
      .from(jobs)
      .where(and(eq(jobs.id, jobId), eq(jobs.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException("Job not found.");
    }
    const job: FileJob = row;
    const file = await this.files.writeByJob(job, boardImagePath(image.fileName, new Date(), randomUUID().slice(0, 8)), Readable.from([image.bytes]));
    const natural = await this.naturalSize(projectId, file.id);
    const w = Math.min(BOARD_AGENT_IMAGE_WIDTH, natural.width);
    const h = Math.max(1, Math.round((w * natural.height) / Math.max(1, natural.width)));
    const { elements } = await this.board(projectId);
    const bounds = unionBounds(elements.map((element) => element.data));
    const x = bounds === undefined ? 0 : Math.round(bounds.x + bounds.w + BOARD_AGENT_IMAGE_GAP);
    const y = bounds === undefined ? 0 : Math.round(bounds.y);
    const ops: BoardOp[] = [{ op: "create", element: { kind: "image", x, y, w, h, fileId: file.id, path: file.path } }];
    const caption = image.caption?.trim().slice(0, BOARD_TEXT_MAX) ?? "";
    if (caption !== "") {
      ops.push({ op: "create", element: { kind: "text", x, y: y + h + 12, w, text: caption, fontSize: 16, color: BOARD_INK } });
    }
    return this.apply(projectId, { kind: "agent", job }, ops);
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
    const lines = ordered.map((row) => `- ${BOARD_KIND_LABELS[row.data.kind]} \`${row.id}\`${describeForAgent(row.data)}`);
    const agentNote = [
      `Context from the board (${String(ordered.length)} selected elements):`,
      ...lines,
      `Look at the selection with mcp__orca__board_view (elementIds: ${JSON.stringify(ids)}) and read details with mcp__orca__board_read. You may put results, sketches and follow-up questions on the board with mcp__orca__board_edit.`,
    ].join("\n");
    return { summary: boardSelectionSummary(ordered.map((row) => row.data.kind)), agentNote };
  }

  /** The board (or a region) as PNG, e.g. so that an agent can look at it. */
  async view(projectId: string, region: BoardRegion | undefined, elementIds: readonly string[] | undefined): Promise<{ png: Buffer; region: BoardRegion; width: number; height: number }> {
    const { elements } = await this.board(projectId);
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

  async getForMember(workspaceId: string, projectId: string): Promise<BoardResponse> {
    await requireProject(this.db, workspaceId, projectId);
    return this.board(projectId);
  }

  async changesForMember(workspaceId: string, projectId: string, since: number): Promise<BoardChangesResponse> {
    await requireProject(this.db, workspaceId, projectId);
    return this.changes(projectId, since);
  }

  async applyByMember(workspaceId: string, projectId: string, userId: string, ops: readonly BoardOp[]): Promise<BoardOpsResponse> {
    await requireProject(this.db, workspaceId, projectId);
    return this.apply(projectId, { kind: "user", userId }, ops);
  }

  // ---------------------------------------------------------------- Shared (also agents)

  /** The whole board: all elements (by `z`) and the latest history entries. */
  async board(projectId: string): Promise<BoardResponse> {
    const rows = await this.db.select().from(boardElements).where(eq(boardElements.projectId, projectId)).orderBy(asc(boardElements.z)).limit(BOARD_ELEMENTS_MAX);
    const events = await this.db.select().from(boardEvents).where(eq(boardEvents.projectId, projectId)).orderBy(desc(boardEvents.seq)).limit(BOARD_EVENTS_RECENT);
    return { version: await this.version(this.db, projectId), elements: rows.map(toElement), events: events.map(toEvent) };
  }

  /** Changes since `since`: changed elements in their current form, deleted IDs, new history entries. */
  async changes(projectId: string, since: number): Promise<BoardChangesResponse> {
    const version = await this.version(this.db, projectId);
    if (since > version) {
      return { version, elements: [], deleted: [], events: [], reset: true };
    }
    if (since === version) {
      return { version, elements: [], deleted: [], events: [], reset: false };
    }
    const touched = await this.db
      .selectDistinct({ elementId: boardEvents.elementId })
      .from(boardEvents)
      .where(and(eq(boardEvents.projectId, projectId), gt(boardEvents.seq, since)));
    if (touched.length > BOARD_ELEMENTS_MAX) {
      return { version, elements: [], deleted: [], events: [], reset: true };
    }
    const ids = touched.map((row) => row.elementId);
    const rows = ids.length === 0 ? [] : await this.db.select().from(boardElements).where(and(eq(boardElements.projectId, projectId), inArray(boardElements.id, ids)));
    const present = new Set(rows.map((row) => row.id));
    const events = await this.db
      .select()
      .from(boardEvents)
      .where(and(eq(boardEvents.projectId, projectId), gt(boardEvents.seq, since)))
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
  async apply(projectId: string, writer: BoardWriter, ops: readonly BoardOp[]): Promise<BoardOpsResponse> {
    const actor = await this.actorOf(writer);
    const result = await this.db.transaction(async (tx) => {
      await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
      let seq = await this.version(tx, projectId);
      const changed = new Map<string, BoardElementRow>();
      const deleted = new Set<string>();
      const now = new Date();
      for (const [index, op] of ops.entries()) {
        const outcome = await this.applyOne(tx, projectId, actor, op, now, index);
        if (outcome === undefined) {
          continue;
        }
        seq += 1;
        await tx.insert(boardEvents).values({ projectId, seq, action: outcome.action, elementId: outcome.id, kind: outcome.kind, actor, createdAt: now });
        if (outcome.row === undefined) {
          changed.delete(outcome.id);
          deleted.add(outcome.id);
        } else {
          deleted.delete(outcome.id);
          changed.set(outcome.id, outcome.row);
        }
      }
      return { version: seq, elements: [...changed.values()].map(toElement), deleted: [...deleted] };
    });
    if (result.elements.length > 0 || result.deleted.length > 0) {
      await this.pubsub.publish({ type: "boardChanged", projectId, version: result.version });
    }
    return result;
  }

  private async applyOne(
    tx: Transaction,
    projectId: string,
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
        const [total] = await tx.select({ value: count() }).from(boardElements).where(eq(boardElements.projectId, projectId));
        if ((total?.value ?? 0) >= BOARD_ELEMENTS_MAX) {
          throw new BadRequestException(`The board is full (at most ${String(BOARD_ELEMENTS_MAX)} elements).`);
        }
        const data = await this.withImagePath(tx, projectId, op.element, index);
        const z = (await this.topZ(tx, projectId)) + 1;
        const [row] = await tx
          .insert(boardElements)
          .values({ id, projectId, kind: data.kind, data, z, createdBy: actor, updatedBy: actor, createdAt: now, updatedAt: now })
          .returning();
        return { id, action: "create", kind: data.kind, row };
      }
      case "update": {
        const current = await this.row(tx, projectId, op.id, index);
        const patched = applyBoardPatch(current.data, op.patch);
        if (!patched.ok) {
          throw new BadRequestException(`${patched.error} (Operation ${String(index + 1)})`);
        }
        const z = op.patch.z === "front" ? (await this.topZ(tx, projectId)) + 1 : op.patch.z === "back" ? (await this.bottomZ(tx, projectId)) - 1 : current.z;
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
          .where(and(eq(boardElements.id, op.id), eq(boardElements.projectId, projectId)))
          .returning();
        // Already deleted (e.g. simultaneously by someone else): nothing to do.
        return row === undefined ? undefined : { id: row.id, action: "delete", kind: row.kind, row: undefined };
      }
      case "reply": {
        const current = await this.row(tx, projectId, op.id, index);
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

  private async row(tx: Transaction, projectId: string, id: string, index: number): Promise<BoardElementRow> {
    const [row] = await tx
      .select()
      .from(boardElements)
      .where(and(eq(boardElements.id, id), eq(boardElements.projectId, projectId)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException(`The element ${id} does not exist (operation ${String(index + 1)}).`);
    }
    return row;
  }

  private async topZ(tx: Transaction, projectId: string): Promise<number> {
    const [row] = await tx.select({ value: max(boardElements.z) }).from(boardElements).where(eq(boardElements.projectId, projectId));
    return row?.value ?? 0;
  }

  private async bottomZ(tx: Transaction, projectId: string): Promise<number> {
    const [row] = await tx.select({ value: min(boardElements.z) }).from(boardElements).where(eq(boardElements.projectId, projectId));
    return row?.value ?? 0;
  }

  private async version(db: Database | Transaction, projectId: string): Promise<number> {
    const [row] = await db.select({ value: max(boardEvents.seq) }).from(boardEvents).where(eq(boardEvents.projectId, projectId));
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
      return data.text.trim() === "" ? "" : `: «${quote(data.text)}»`;
    case "comment":
      return `: "${quote(data.text)}"${data.replies.length === 0 ? "" : ` (${String(data.replies.length)} replies)`}`;
    case "image":
      return data.path === null ? "" : ` (Files: \`${data.path}\`)`;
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
