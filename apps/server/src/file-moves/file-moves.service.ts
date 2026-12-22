import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type FileMove,
  type ImageReview,
  type MoveFilesResponse,
  moveInReference,
  type MoveItem,
  type MoveProblem,
  moveProblemText,
  planMoves,
  type ProjectFile,
  REFERENCE_LINKED_FILES_MAX,
  REFERENCES_DIR,
  referenceSheetPath,
  type ReferenceSlug,
  tooManyLinkedFiles,
} from "@orca/protocol";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { BoardService } from "../board/board.service.js";
import { requireProject } from "../common/project-lookup.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { agentQuestions, jobs, projectFiles, projects, users } from "../db/schema.js";
import { FilesService } from "../files/files.service.js";
import { mimeTypeOf } from "../files/mime-types.js";
import { ReferenceChanges } from "../files/reference-changes.js";
import { ReferencesService } from "../files/references.service.js";
import { KnowledgeReferencesService } from "../knowledge/knowledge-references.service.js";

/**
 * Renames and moves files and folders in Files. Everything that stores a path follows in the same transaction: the
 * sheets of references, images on boards, chat attachments and image reviews; the knowledge entries of a reference
 * keep their identity when its folder is renamed.
 */
@Injectable()
export class FileMovesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly files: FilesService,
    private readonly references: ReferencesService,
    private readonly referenceChanges: ReferenceChanges,
    private readonly boards: BoardService,
    private readonly knowledge: KnowledgeReferencesService,
  ) {}

  async moveByMember(workspaceId: string, projectId: string, userId: string, items: readonly MoveItem[]): Promise<MoveFilesResponse> {
    await requireProject(this.db, workspaceId, projectId);
    const [user] = await this.db.select({ name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
    const by = (user?.name ?? "").slice(0, 80);
    const newKeys: string[] = [];
    const oldKeys: string[] = [];
    let result;
    try {
      result = await this.db.transaction(async (tx) => {
        // The same lock as for uploads: no file or sheet changes while the paths are checked and rewritten.
        await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
        const all = await tx.select({ id: projectFiles.id, path: projectFiles.path }).from(projectFiles).where(eq(projectFiles.projectId, projectId));
        const plan = planMoves(all, items);
        if (!plan.ok) {
          throw problemException(plan.problem);
        }
        if (plan.moves.length === 0) {
          return { movedFiles: 0, updatedReferences: [], boards: [], referencesChanged: false };
        }
        const at = new Date().toISOString();
        const moved = (await this.references.list(projectId)).flatMap(({ slug, sheet }) => {
          const to = sheet === null ? undefined : moveInReference({ slug, sheet }, plan, at, by);
          return sheet === null || to === undefined ? [] : [{ from: { slug, sheet }, to }];
        });
        const full = moved.find(({ to }) => tooManyLinkedFiles(to.sheet));
        if (full !== undefined) {
          throw new BadRequestException(`The reference "${full.to.sheet.name}" can link at most ${String(REFERENCE_LINKED_FILES_MAX)} files outside its folder.`);
        }

        await this.movePaths(tx, projectId, plan.moves);
        for (const { to } of moved) {
          const bytes = Buffer.from(`${JSON.stringify(to.sheet, null, 2)}\n`, "utf8");
          const keys = await this.files.replaceContent(tx, projectId, referenceSheetPath(to.slug), bytes, { kind: "user", userId });
          newKeys.push(keys.newKey);
          oldKeys.push(keys.oldKey);
        }
        await this.knowledge.moveRefs(tx, projectId, moved);
        await this.moveInReviews(tx, projectId, plan.moves, new Map(moved.map(({ from, to }) => [from.slug, to.slug])));
        const boards = await this.boards.moveImagePaths(tx, projectId, userId, new Map(plan.moves.map((move) => [move.id, move.to])));
        return {
          movedFiles: plan.moves.length,
          updatedReferences: moved.map(({ to }) => ({ slug: to.slug, name: to.sheet.name })),
          boards,
          referencesChanged: moved.length > 0 || plan.moves.some((move) => move.from.startsWith(`${REFERENCES_DIR}/`) || move.to.startsWith(`${REFERENCES_DIR}/`)),
        };
      });
    } catch (error: unknown) {
      for (const key of newKeys) {
        await this.files.discardBlob(projectId, key);
      }
      throw error;
    }
    for (const key of oldKeys) {
      await this.files.discardBlob(projectId, key);
    }
    if (result.referencesChanged) {
      this.referenceChanges.notify(projectId);
    }
    await this.boards.publishVersions(projectId, result.boards);
    return { movedFiles: result.movedFiles, updatedReferences: result.updatedReferences };
  }

  /** New paths in Files (the type follows the extension) and in chat attachments (their shown name stays as it was sent). */
  private async movePaths(tx: Transaction, projectId: string, moves: readonly FileMove[]): Promise<void> {
    const rows = JSON.stringify(moves.map((move) => ({ id: move.id, path: move.to, mime: mimeTypeOf(move.to) })));
    await tx.execute(sql`
      UPDATE project_files AS f SET path = v.path, mime_type = v.mime
      FROM jsonb_to_recordset(${rows}::text::jsonb) AS v(id uuid, path text, mime text)
      WHERE f.id = v.id AND f.project_id = ${projectId}`);
    await tx.execute(sql`
      UPDATE message_files AS m SET path = v.path
      FROM jsonb_to_recordset(${rows}::text::jsonb) AS v(id uuid, path text)
      WHERE m.file_id = v.id`);
  }

  /** Image reviews record their files and reference: the agent gets the paths with the answer, and "Add to reference" needs the slug. */
  private async moveInReviews(tx: Transaction, projectId: string, moves: readonly FileMove[], slugs: ReadonlyMap<ReferenceSlug, ReferenceSlug>): Promise<void> {
    const paths = new Map(moves.map((move) => [move.id, move.to]));
    const rows = await tx
      .select({ id: agentQuestions.id, review: agentQuestions.review })
      .from(agentQuestions)
      .innerJoin(jobs, eq(jobs.id, agentQuestions.jobId))
      .where(and(eq(jobs.projectId, projectId), isNotNull(agentQuestions.review)));
    const follow = (file: ProjectFile): ProjectFile => ({ ...file, path: paths.get(file.id) ?? file.path });
    for (const { id, review } of rows) {
      if (review === null) {
        continue;
      }
      const { reference } = review;
      const next: Pick<ImageReview, "reference" | "images"> = {
        images: review.images.map(follow),
        reference: reference === null ? null : { ...reference, slug: slugs.get(reference.slug) ?? reference.slug, images: reference.images.map(follow) },
      };
      if (JSON.stringify(next) !== JSON.stringify({ images: review.images, reference })) {
        await tx.update(agentQuestions).set({ review: next }).where(eq(agentQuestions.id, id));
      }
    }
  }
}

function problemException(problem: MoveProblem): Error {
  const text = moveProblemText(problem);
  switch (problem.code) {
    case "missing":
      return new NotFoundException(text);
    case "exists":
      return new ConflictException(text);
    default:
      return new BadRequestException(text);
  }
}
