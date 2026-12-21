import { randomBytes } from "node:crypto";
import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKENS_MAX_PER_USER,
  type AccessToken,
  type AccessTokenListResponse,
  type CreateAccessTokenRequest,
  type CreateAccessTokenResponse,
  EXTERNAL_MCP_PATH,
  type OkResponse,
} from "@orca/protocol";
import { and, asc, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { hashToken } from "../auth/session.service.js";
import { toIso } from "../common/time.js";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { instanceSettings, type PersonalAccessTokenRow, personalAccessTokens, projects, users, workspaceMembers, workspaces } from "../db/schema.js";

/** `last_used_at` is written at most this often. */
const TOUCH_INTERVAL_MS = 60_000;
const DAY_MS = 86_400_000;

/** A project the token's user may reach right now. */
export interface AccessibleProject {
  readonly id: string;
  readonly name: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
}

/** A checked token: who it acts for and what it may. */
export interface TokenIdentity {
  readonly tokenId: string;
  readonly tokenName: string;
  readonly userId: string;
  readonly userName: string;
  readonly canPropose: boolean;
  /** The user's projects (membership checked now), limited to the token's choice. */
  readonly projects: readonly AccessibleProject[];
}

/** Personal access tokens: like session tokens, only their SHA-256 is stored; the plaintext is returned once. */
@Injectable()
export class AccessTokensService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private async projectsOf(userId: string): Promise<AccessibleProject[]> {
    return this.db
      .select({ id: projects.id, name: projects.name, workspaceId: workspaces.id, workspaceName: workspaces.name })
      .from(projects)
      .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
      .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, userId)))
      .where(isNull(projects.archivedAt))
      .orderBy(asc(workspaces.name), asc(projects.name), asc(projects.id));
  }

  private view(row: PersonalAccessTokenRow, mine: readonly AccessibleProject[]): AccessToken {
    return {
      id: row.id,
      name: row.name,
      hint: row.hint,
      scope: row.scope,
      allProjects: row.allProjects,
      projects: row.allProjects ? [] : mine.filter((project) => row.projectIds.includes(project.id)).map(({ id, name, workspaceName }) => ({ id, name, workspaceName })),
      expiresAt: row.expiresAt === null ? null : toIso(row.expiresAt),
      revokedAt: row.revokedAt === null ? null : toIso(row.revokedAt),
      lastUsedAt: row.lastUsedAt === null ? null : toIso(row.lastUsedAt),
      createdAt: toIso(row.createdAt),
    };
  }

  private async mcpUrl(): Promise<string> {
    const [settings] = await this.db.select({ publicUrl: instanceSettings.publicUrl }).from(instanceSettings).limit(1);
    return `${(settings?.publicUrl ?? this.config.defaultBaseUrl).replace(/\/+$/, "")}${EXTERNAL_MCP_PATH}`;
  }

  async list(userId: string): Promise<AccessTokenListResponse> {
    const rows = await this.db.select().from(personalAccessTokens).where(eq(personalAccessTokens.userId, userId)).orderBy(desc(personalAccessTokens.createdAt), asc(personalAccessTokens.id));
    const mine = await this.projectsOf(userId);
    return {
      tokens: rows.map((row) => this.view(row, mine)),
      projects: mine.map(({ id, name, workspaceName }) => ({ id, name, workspaceName })),
      mcpUrl: await this.mcpUrl(),
    };
  }

  async create(userId: string, request: CreateAccessTokenRequest, now: Date = new Date()): Promise<CreateAccessTokenResponse> {
    const mine = await this.projectsOf(userId);
    const projectIds = request.allProjects ? [] : [...new Set(request.projectIds)];
    if (projectIds.some((id) => !mine.some((project) => project.id === id))) {
      throw new BadRequestException("You can only limit a token to projects you are a member of.");
    }
    const [counted] = await this.db
      .select({ active: sql<number>`count(*)::int` })
      .from(personalAccessTokens)
      .where(and(eq(personalAccessTokens.userId, userId), isNull(personalAccessTokens.revokedAt)));
    if ((counted?.active ?? 0) >= ACCESS_TOKENS_MAX_PER_USER) {
      throw new BadRequestException(`At most ${String(ACCESS_TOKENS_MAX_PER_USER)} tokens. Revoke one you no longer use.`);
    }
    const token = `${ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const [row] = await this.db
      .insert(personalAccessTokens)
      .values({
        userId,
        name: request.name,
        tokenHash: hashToken(token),
        hint: token.slice(-4),
        scope: request.scope,
        allProjects: request.allProjects,
        projectIds,
        expiresAt: request.expiresInDays === null ? null : new Date(now.getTime() + request.expiresInDays * DAY_MS),
      })
      .returning();
    if (row === undefined) {
      throw new Error("Access token not created.");
    }
    return { accessToken: this.view(row, mine), token };
  }

  async revoke(userId: string, tokenId: string): Promise<OkResponse> {
    const [row] = await this.db
      .update(personalAccessTokens)
      .set({ revokedAt: sql`coalesce(${personalAccessTokens.revokedAt}, now())` })
      .where(and(eq(personalAccessTokens.id, tokenId), eq(personalAccessTokens.userId, userId)))
      .returning({ id: personalAccessTokens.id });
    if (row === undefined) {
      throw new NotFoundException("Token not found.");
    }
    return { ok: true };
  }

  /** The identity behind a bearer token, or `undefined` if it is unknown, revoked or expired. */
  async authenticate(token: string, now: Date = new Date()): Promise<TokenIdentity | undefined> {
    if (!token.startsWith(ACCESS_TOKEN_PREFIX) || token.length > 200) {
      return undefined;
    }
    const [found] = await this.db
      .select({ token: personalAccessTokens, userName: users.displayName })
      .from(personalAccessTokens)
      .innerJoin(users, eq(users.id, personalAccessTokens.userId))
      .where(eq(personalAccessTokens.tokenHash, hashToken(token)))
      .limit(1);
    if (found === undefined) {
      return undefined;
    }
    const row = found.token;
    if (row.revokedAt !== null || (row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime())) {
      return undefined;
    }
    await this.db
      .update(personalAccessTokens)
      .set({ lastUsedAt: now })
      .where(and(eq(personalAccessTokens.id, row.id), or(isNull(personalAccessTokens.lastUsedAt), lt(personalAccessTokens.lastUsedAt, new Date(now.getTime() - TOUCH_INTERVAL_MS)))));
    const mine = await this.projectsOf(row.userId);
    return {
      tokenId: row.id,
      tokenName: row.name,
      userId: row.userId,
      userName: found.userName,
      canPropose: row.scope === "propose",
      projects: row.allProjects ? mine : mine.filter((project) => row.projectIds.includes(project.id)),
    };
  }
}
