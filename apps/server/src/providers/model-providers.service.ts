import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  effectiveBaseUrl,
  type JobProvider,
  type ModelProvider,
  type ModelProviderInput,
  type OkResponse,
  providerAllowHost,
  providerCli,
  providerNeedsApiKey,
} from "@orca/protocol";
import { and, asc, count, eq, inArray, isNotNull } from "drizzle-orm";
import { AuditService } from "../audit/audit.service.js";
import { isUniqueViolation } from "../common/db-errors.js";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { type ModelProviderRow, modelProviders, projectAgents, teamTemplateAgents } from "../db/schema.js";
import { loadSecretKey, SecretBox } from "../harness/secret-box.js";
import type { WorkspaceMembership } from "../workspaces/workspace-access.guard.js";

/** An agent's choice as far as the provider check needs it. */
export interface AgentProviderChoice {
  readonly capability: string;
  readonly providerId: string | null;
}

/** Last 4 characters of a key for the display; short keys are not shown at all. */
function keyHint(key: string): string | null {
  return key.length >= 12 ? `…${key.slice(-4)}` : null;
}

/**
 * Model providers of a workspace (FR-PROV-01..04): API keys and compatible endpoints on which agents run instead of the
 * CLI's login on the host. Keys are encrypted with the same key as the harness secrets and never leave the server
 * except in `assignJob` to the host that runs the job.
 */
@Injectable()
export class ModelProvidersService {
  private readonly secrets: SecretBox;

  constructor(
    @Inject(CONFIG) config: AppConfig,
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {
    this.secrets = new SecretBox(loadSecretKey(config.dataDir, config.secretKey));
  }

  async list(workspaceId: string): Promise<ModelProvider[]> {
    const rows = await this.db.select().from(modelProviders).where(eq(modelProviders.workspaceId, workspaceId)).orderBy(asc(modelProviders.name), asc(modelProviders.id));
    if (rows.length === 0) {
      return [];
    }
    const ids = rows.map((row) => row.id);
    const usage = new Map<string, number>();
    const add = (entries: readonly { providerId: string | null; value: number }[]) => {
      for (const entry of entries) {
        if (entry.providerId !== null) {
          usage.set(entry.providerId, (usage.get(entry.providerId) ?? 0) + entry.value);
        }
      }
    };
    add(await this.db.select({ providerId: projectAgents.providerId, value: count() }).from(projectAgents).where(inArray(projectAgents.providerId, ids)).groupBy(projectAgents.providerId));
    add(await this.db.select({ providerId: teamTemplateAgents.providerId, value: count() }).from(teamTemplateAgents).where(inArray(teamTemplateAgents.providerId, ids)).groupBy(teamTemplateAgents.providerId));
    return rows.map((row) => this.toView(row, usage.get(row.id) ?? 0));
  }

  async get(workspaceId: string, providerId: string): Promise<ModelProvider> {
    const found = (await this.list(workspaceId)).find((provider) => provider.id === providerId);
    if (found === undefined) {
      throw new NotFoundException("Model provider not found.");
    }
    return found;
  }

  async create(membership: WorkspaceMembership, input: ModelProviderInput): Promise<ModelProvider> {
    if (providerNeedsApiKey(input.kind) && input.apiKey === undefined) {
      throw new BadRequestException("The official API needs a key.");
    }
    try {
      const id = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(modelProviders)
          .values({
            workspaceId: membership.workspaceId,
            name: input.name,
            kind: input.kind,
            baseUrl: input.baseUrl,
            apiKey: input.apiKey === undefined ? null : this.secrets.encrypt(input.apiKey),
          })
          .returning({ id: modelProviders.id });
        if (row === undefined) {
          throw new Error("Model provider not created.");
        }
        await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "model_provider.created", target: { providerId: row.id, name: input.name, kind: input.kind } });
        return row.id;
      });
      return await this.get(membership.workspaceId, id);
    } catch (error) {
      throw conflictOrRethrow(error);
    }
  }

  /**
   * Changes name, address and key. The kind may only change within the same CLI while agents use the provider, so that an
   * agent never ends up with a provider its CLI cannot talk to.
   */
  async update(membership: WorkspaceMembership, providerId: string, input: ModelProviderInput): Promise<ModelProvider> {
    try {
      await this.db.transaction(async (tx) => {
        const current = await this.findRow(tx, membership.workspaceId, providerId);
        const apiKey = input.clearApiKey ? null : input.apiKey === undefined ? current.apiKey : this.secrets.encrypt(input.apiKey);
        if (providerNeedsApiKey(input.kind) && apiKey === null) {
          throw new BadRequestException("The official API needs a key.");
        }
        if (providerCli(input.kind) !== providerCli(current.kind) && (await this.isUsed(tx, providerId))) {
          throw new BadRequestException("Agents use this provider with their CLI; the kind can only change to one for the same CLI.");
        }
        await tx.update(modelProviders).set({ name: input.name, kind: input.kind, baseUrl: input.baseUrl, apiKey }).where(eq(modelProviders.id, providerId));
        await this.audit.record(tx, {
          workspaceId: membership.workspaceId,
          actorUserId: membership.userId,
          action: "model_provider.updated",
          target: { providerId, name: input.name, kind: input.kind, keyChanged: input.apiKey !== undefined || input.clearApiKey ? "yes" : "no" },
        });
      });
      return await this.get(membership.workspaceId, providerId);
    } catch (error) {
      throw conflictOrRethrow(error);
    }
  }

  /** Deletes the provider; agents that used it go back to the CLI's login (foreign key `set null`). */
  async remove(membership: WorkspaceMembership, providerId: string): Promise<OkResponse> {
    await this.db.transaction(async (tx) => {
      const current = await this.findRow(tx, membership.workspaceId, providerId);
      await tx.delete(modelProviders).where(eq(modelProviders.id, providerId));
      await this.audit.record(tx, { workspaceId: membership.workspaceId, actorUserId: membership.userId, action: "model_provider.deleted", target: { providerId, name: current.name } });
    });
    return { ok: true };
  }

  /**
   * Checks the providers chosen for agents: they must belong to the workspace and fit the agent's CLI (Anthropic kinds
   * for `claude`, OpenAI kinds for `codex`). Throws `BadRequestException` with a message for the form otherwise.
   */
  async assertAgentProviders(tx: Database | Transaction, workspaceId: string, agents: readonly AgentProviderChoice[]): Promise<void> {
    const ids = [...new Set(agents.map((agent) => agent.providerId).filter((id): id is string => id !== null))];
    if (ids.length === 0) {
      return;
    }
    const rows = await tx
      .select({ id: modelProviders.id, kind: modelProviders.kind, name: modelProviders.name })
      .from(modelProviders)
      .where(and(eq(modelProviders.workspaceId, workspaceId), inArray(modelProviders.id, ids)));
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const agent of agents) {
      if (agent.providerId === null) {
        continue;
      }
      const provider = byId.get(agent.providerId);
      if (provider === undefined) {
        throw new BadRequestException("Unknown model provider.");
      }
      const cli = providerCli(provider.kind);
      if (agent.capability !== cli) {
        throw new BadRequestException(`The model provider "${provider.name}" runs with ${cli === "claude" ? "Claude Code" : "Codex"}; the agent needs the capability "${cli}".`);
      }
    }
  }

  /** The provider of a job for `assignJob` with the decrypted key; `undefined` without a provider. */
  async jobProvider(providerId: string | null): Promise<JobProvider | undefined> {
    if (providerId === null) {
      return undefined;
    }
    const [row] = await this.db.select().from(modelProviders).where(eq(modelProviders.id, providerId)).limit(1);
    if (row === undefined) {
      return undefined;
    }
    return {
      kind: row.kind,
      baseUrl: effectiveBaseUrl(row),
      ...(row.apiKey === null ? {} : { apiKey: this.secrets.decrypt(row.apiKey) }),
    };
  }

  /**
   * Hosts that the runners of a project must reach for the providers its agents use (network allowlist). Local
   * addresses (IP, `localhost`) are left out: the egress proxy blocks them on principle.
   */
  async allowHosts(projectId: string): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ kind: modelProviders.kind, baseUrl: modelProviders.baseUrl })
      .from(projectAgents)
      .innerJoin(modelProviders, eq(modelProviders.id, projectAgents.providerId))
      .where(and(eq(projectAgents.projectId, projectId), isNotNull(projectAgents.providerId)));
    const hosts = rows.map((row) => providerAllowHost(effectiveBaseUrl(row))).filter((host): host is string => host !== undefined);
    return [...new Set(hosts)];
  }

  private async findRow(tx: Transaction, workspaceId: string, providerId: string): Promise<ModelProviderRow> {
    const [row] = await tx
      .select()
      .from(modelProviders)
      .where(and(eq(modelProviders.id, providerId), eq(modelProviders.workspaceId, workspaceId)))
      .limit(1)
      .for("update");
    if (row === undefined) {
      throw new NotFoundException("Model provider not found.");
    }
    return row;
  }

  private async isUsed(tx: Transaction, providerId: string): Promise<boolean> {
    const [inProjects] = await tx.select({ value: count() }).from(projectAgents).where(eq(projectAgents.providerId, providerId));
    const [inTemplates] = await tx.select({ value: count() }).from(teamTemplateAgents).where(eq(teamTemplateAgents.providerId, providerId));
    return (inProjects?.value ?? 0) + (inTemplates?.value ?? 0) > 0;
  }

  private toView(row: ModelProviderRow, agentCount: number): ModelProvider {
    let hint: string | null = null;
    if (row.apiKey !== null) {
      try {
        hint = keyHint(this.secrets.decrypt(row.apiKey));
      } catch {
        hint = null;
      }
    }
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      kind: row.kind,
      baseUrl: row.baseUrl,
      hasApiKey: row.apiKey !== null,
      apiKeyHint: hint,
      agentCount,
      createdAt: toIso(row.createdAt),
      updatedAt: toIso(row.updatedAt),
    };
  }
}

function conflictOrRethrow(error: unknown): unknown {
  return isUniqueViolation(error) ? new ConflictException("A model provider with this name already exists in the workspace.") : error;
}
