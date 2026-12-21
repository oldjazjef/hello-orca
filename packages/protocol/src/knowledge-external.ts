import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Knowledge base, stage 4: personal access tokens for the external MCP endpoint, the health score, the Obsidian export
// and semantic search settings. (Time travel is the `asOf` parameter of the list, graph and entry queries.)

// ---------------------------------------------------------------- Personal access tokens

/** Path of the external MCP endpoint (Streamable HTTP, stateless). */
export const EXTERNAL_MCP_PATH = "/api/mcp";
/** Every personal access token starts with this, so that leaked ones are recognised (and redacted). */
export const ACCESS_TOKEN_PREFIX = "orca_pat_";
export const ACCESS_TOKEN_NAME_MAX = 60;
export const ACCESS_TOKENS_MAX_PER_USER = 50;
export const ACCESS_TOKEN_EXPIRY_MAX_DAYS = 730;

/** `read`: search and read; `propose`: also add entries that wait for a review. */
export const AccessTokenScope = z.enum(["read", "propose"]);
export type AccessTokenScope = z.infer<typeof AccessTokenScope>;

export const CreateAccessTokenRequest = z
  .object({
    name: z.string().trim().min(1, { error: "Please enter a name." }).max(ACCESS_TOKEN_NAME_MAX),
    scope: AccessTokenScope.default("read"),
    /** `true`: every project the user is (or becomes) a member of; otherwise only `projectIds`. */
    allProjects: z.boolean(),
    projectIds: z.array(z.uuid()).max(200).default([]),
    /** `null`: does not expire. */
    expiresInDays: z.number().int().min(1).max(ACCESS_TOKEN_EXPIRY_MAX_DAYS).nullable().default(90),
  })
  .refine((request) => request.allProjects || request.projectIds.length > 0, { path: ["projectIds"], error: "Choose at least one project." });
export type CreateAccessTokenRequest = z.output<typeof CreateAccessTokenRequest>;
export type CreateAccessTokenRequestInput = z.input<typeof CreateAccessTokenRequest>;

export const AccessToken = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Last 4 characters, to tell tokens apart. */
  hint: z.string(),
  scope: AccessTokenScope,
  allProjects: z.boolean(),
  /** The chosen projects the user can still see (empty with `allProjects`). */
  projects: z.array(z.object({ id: z.uuid(), name: z.string(), workspaceName: z.string() })),
  expiresAt: IsoTimestamp.nullable(),
  revokedAt: IsoTimestamp.nullable(),
  lastUsedAt: IsoTimestamp.nullable(),
  createdAt: IsoTimestamp,
});
export type AccessToken = z.infer<typeof AccessToken>;

/** `GET /api/access-tokens`: the caller's tokens (newest first) and the projects a new token can be limited to. */
export const AccessTokenListResponse = z.object({
  tokens: z.array(AccessToken),
  projects: z.array(z.object({ id: z.uuid(), name: z.string(), workspaceName: z.string() })),
  /** Address of the MCP endpoint as tools outside reach it. */
  mcpUrl: z.string(),
});
export type AccessTokenListResponse = z.infer<typeof AccessTokenListResponse>;

/** Response of `POST /api/access-tokens`: the only time the token itself is returned. */
export const CreateAccessTokenResponse = z.object({ accessToken: AccessToken, token: z.string() });
export type CreateAccessTokenResponse = z.infer<typeof CreateAccessTokenResponse>;

// ---------------------------------------------------------------- Health

/** The parts of the health score with their weights; see `docs/knowledge.md` for the formula. */
export const KnowledgeHealthComponentName = z.enum(["review", "freshness", "consistency", "currency", "completeness", "coverage"]);
export type KnowledgeHealthComponentName = z.infer<typeof KnowledgeHealthComponentName>;

export const KnowledgeHealthCounts = z.object({
  /** Approved, proposed and outdated entries (rejected and superseded ones do not count). */
  entries: z.number().int().min(0),
  approved: z.number().int().min(0),
  proposed: z.number().int().min(0),
  /** Outdated, or approved and flagged by knowledge maintenance. */
  outdated: z.number().int().min(0),
  contradictions: z.number().int().min(0),
  /** Approved and proposed entries not edited for `KNOWLEDGE_STALE_DAYS_DEFAULT` days. */
  stale: z.number().int().min(0),
  /** Entries with at least one gap (see the graph metrics). */
  gaps: z.number().int().min(0),
  requirements: z.number().int().min(0),
  /** Requirements that are implemented or tested. */
  coveredRequirements: z.number().int().min(0),
});
export type KnowledgeHealthCounts = z.infer<typeof KnowledgeHealthCounts>;

export const KnowledgeHealthComponent = z.object({
  name: KnowledgeHealthComponentName,
  weight: z.number().int(),
  /** 0 to 1; `null` = does not apply (for example no requirements), its weight is left out. */
  value: z.number().min(0).max(1).nullable(),
});
export type KnowledgeHealthComponent = z.infer<typeof KnowledgeHealthComponent>;

export const KnowledgeHealth = z.object({
  /** 0 to 100; `null` without entries. */
  score: z.number().int().min(0).max(100).nullable(),
  counts: KnowledgeHealthCounts,
  components: z.array(KnowledgeHealthComponent),
  /** One value per day on which the health was looked at (oldest first, at most 180, includes today). */
  history: z.array(z.object({ day: z.iso.date(), score: z.number().int().min(0).max(100).nullable() })),
});
export type KnowledgeHealth = z.infer<typeof KnowledgeHealth>;

// ---------------------------------------------------------------- Time travel and export

/** A day (`2026-03-01`, meaning its end in UTC) or a timestamp. */
export const KnowledgeAsOf = z.union([z.iso.date(), IsoTimestamp]);

/** The moment an `asOf` value means. */
export function asOfDate(value: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value);
}

/** Query of `GET …/knowledge/:id`. */
export const GetKnowledgeQuery = z.object({ asOf: KnowledgeAsOf.optional() });
export type GetKnowledgeQuery = z.output<typeof GetKnowledgeQuery>;

/** Query of `GET …/knowledge/export.zip`. */
export const KnowledgeExportQuery = z.object({
  includeProposed: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
});
export type KnowledgeExportQuery = z.output<typeof KnowledgeExportQuery>;

// ---------------------------------------------------------------- Semantic search

export const EMBEDDING_MODEL_MAX = 200;

export const UpdateEmbeddingSettingsRequest = z
  .object({
    /** `null` switches semantic search off. */
    providerId: z.uuid().nullable(),
    model: z.string().trim().max(EMBEDDING_MODEL_MAX).default(""),
  })
  .refine((request) => request.providerId === null || request.model !== "", { path: ["model"], error: "Name the embedding model." });
export type UpdateEmbeddingSettingsRequest = z.output<typeof UpdateEmbeddingSettingsRequest>;

/** `GET /api/admin/knowledge/embeddings` (instance admins). */
export const EmbeddingSettings = z.object({
  /** `installable`: the database offers the `vector` extension; `ready`: it is enabled and the table exists. */
  vector: z.enum(["unavailable", "installable", "ready"]),
  providerId: z.uuid().nullable(),
  model: z.string(),
  /** Model providers with an OpenAI-compatible endpoint, of all workspaces. */
  providers: z.array(z.object({ id: z.uuid(), name: z.string(), workspaceName: z.string(), baseUrl: z.string() })),
  /** Entries with an up-to-date embedding / entries that should have one. */
  indexed: z.number().int().min(0),
  total: z.number().int().min(0),
  /** The last problem reaching the provider; `null` after a success. */
  lastError: z.string().nullable(),
});
export type EmbeddingSettings = z.infer<typeof EmbeddingSettings>;
