import { Inject, Injectable } from "@nestjs/common";
import {
  type KnowledgeEntry,
  type KnowledgeGetInput,
  type KnowledgeProposeInput,
  type KnowledgeRelatedInput,
  type KnowledgeRulesInput,
  type KnowledgeSearchInput,
} from "@orca/protocol";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module.js";
import { knowledgeEntries } from "../db/schema.js";
import { KnowledgeAgentService, VALID_NOW } from "../knowledge/knowledge-agent.service.js";
import { KnowledgeReferencesService } from "../knowledge/knowledge-references.service.js";
import { KnowledgeService } from "../knowledge/knowledge.service.js";
import type { AccessibleProject, TokenIdentity } from "./access-tokens.service.js";

/** A message for the caller of a tool (not a server fault). */
export class ExternalToolError extends Error {}

const NOT_FOUND = "There is no knowledge entry with this ID that may be read here.";

/**
 * What may leave hello-orca: approved entries with confidentiality `normal` (SQL form of `isEntryExternal`), so
 * `no_external` and `project_only` entries are never returned, not even for their own project.
 */
const EXTERNAL = and(eq(knowledgeEntries.status, "approved"), eq(knowledgeEntries.confidentiality, "normal")) ?? sql`false`;

/** Finds the project a tool names: its ID, or "workspace/project" (or just the project name if it is unique). */
export function resolveProject(projects: readonly AccessibleProject[], reference: string): AccessibleProject {
  const wanted = reference.trim().toLowerCase();
  const byId = projects.find((project) => project.id === wanted);
  if (byId !== undefined) {
    return byId;
  }
  const qualified = projects.filter((project) => `${project.workspaceName}/${project.name}`.toLowerCase() === wanted);
  const matches = qualified.length > 0 ? qualified : projects.filter((project) => project.name.toLowerCase() === wanted);
  const [match, ...others] = matches;
  if (match === undefined) {
    throw new ExternalToolError(`Unknown project "${reference}" (or this token may not read it). Call list_projects.`);
  }
  if (others.length > 0) {
    throw new ExternalToolError(`Several projects are called "${reference}". Use the project ID from list_projects.`);
  }
  return match;
}

/** The knowledge tools of the external MCP endpoint. */
@Injectable()
export class ExternalKnowledgeService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly knowledge: KnowledgeService,
    private readonly agents: KnowledgeAgentService,
    private readonly references: KnowledgeReferencesService,
  ) {}

  private async scope(identity: TokenIdentity, reference: string) {
    const project = resolveProject(identity.projects, reference);
    await this.references.ensure(project.id);
    const viewer = this.knowledge.viewerOf(project.workspaceId, project.id, true);
    return { project, viewer, visible: and(this.knowledge.visibleCondition(viewer), EXTERNAL) ?? sql`false` };
  }

  private async recordOf(visible: SQL, id: string) {
    const record = await this.knowledge.recordWhere(id, visible);
    if (record === undefined) {
      throw new ExternalToolError(NOT_FOUND);
    }
    return record;
  }

  private briefs(entries: readonly KnowledgeEntry[]) {
    return this.agents.briefs(entries);
  }

  async search(identity: TokenIdentity, project: string, input: KnowledgeSearchInput) {
    const { visible } = await this.scope(identity, project);
    const list = await this.knowledge.listWhere(visible, { q: input.query, kind: input.kind, status: undefined, limit: input.limit, offset: 0 });
    return { entries: await this.briefs(list.entries), total: list.total };
  }

  async get(identity: TokenIdentity, project: string, input: KnowledgeGetInput) {
    const { visible } = await this.scope(identity, project);
    const record = await this.recordOf(visible, input.id);
    const entry = this.knowledge.entryOf(record);
    const [brief] = await this.briefs([entry]);
    return { entry: { ...brief, body: entry.body, validFrom: entry.validFrom, validUntil: entry.validUntil } };
  }

  async related(identity: TokenIdentity, project: string, input: KnowledgeRelatedInput) {
    const { visible, viewer } = await this.scope(identity, project);
    await this.recordOf(visible, input.id);
    const ends = [
      ...(await this.knowledge.edgeEnds(input.id, "out", viewer)).map((end) => ({ direction: "out" as const, end })),
      ...(await this.knowledge.edgeEnds(input.id, "in", viewer)).map((end) => ({ direction: "in" as const, end })),
    ];
    const related = [];
    for (const { direction, end } of ends) {
      const record = await this.knowledge.recordWhere(end.entryId, visible);
      if (record === undefined) {
        continue;
      }
      const [entry] = await this.briefs([this.knowledge.entryOf(record)]);
      related.push({ direction, kind: end.kind, entry });
      if (related.length >= 100) {
        break;
      }
    }
    return { related };
  }

  async rules(identity: TokenIdentity, project: string, input: KnowledgeRulesInput) {
    const { visible } = await this.scope(identity, project);
    const list = await this.knowledge.listWhere(visible, { q: input.topic === "" ? undefined : input.topic, kind: undefined, status: undefined, limit: input.limit, offset: 0 }, [
      inArray(knowledgeEntries.kind, ["rule", "decision"]),
      VALID_NOW,
    ]);
    return { entries: await this.briefs(list.entries) };
  }

  /** A new entry that always waits for a review; only for tokens with the `propose` scope. */
  async propose(identity: TokenIdentity, project: string, input: Pick<KnowledgeProposeInput, "kind" | "title" | "body" | "tags" | "relatesTo">) {
    if (!identity.canPropose) {
      throw new ExternalToolError("This token may only read.");
    }
    const { project: target, visible } = await this.scope(identity, project);
    for (const relation of input.relatesTo ?? []) {
      await this.recordOf(visible, relation.id);
    }
    const base = await this.knowledge.baseFor("project", target.id);
    // Only entries the caller may see count as duplicates, so that nothing confidential is revealed.
    const [duplicate] = await this.db
      .select({ id: knowledgeEntries.id, status: knowledgeEntries.status })
      .from(knowledgeEntries)
      .where(
        and(
          eq(knowledgeEntries.baseId, base.id),
          eq(knowledgeEntries.kind, input.kind),
          eq(knowledgeEntries.confidentiality, "normal"),
          inArray(knowledgeEntries.status, ["proposed", "approved"]),
          sql`lower(${knowledgeEntries.title}) = lower(${input.title})`,
        ),
      )
      .limit(1);
    if (duplicate !== undefined) {
      return { id: duplicate.id, status: duplicate.status, created: false, redacted: [] };
    }
    const name = `Token ${identity.tokenName} (${identity.userName})`.slice(0, 120);
    const actor = { kind: "user", userId: identity.userId, name } as const;
    const created = await this.db.transaction((tx) =>
      this.knowledge.insertEntry(
        tx,
        base.id,
        actor,
        {
          kind: input.kind,
          title: input.title,
          body: input.body,
          tags: input.tags,
          status: "proposed",
          sources: [{ kind: "manual", ref: `token:${identity.tokenId}` }],
          relations: (input.relatesTo ?? []).map((relation) => ({ toId: relation.id, kind: relation.kind })),
        },
        "Proposed through the external MCP endpoint.",
      ),
    );
    await this.knowledge.changed(target.id);
    return { id: created.id, status: "proposed" as const, created: true, redacted: created.redacted };
  }
}
