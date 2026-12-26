import { type AnyPgColumn, bigint, boolean, doublePrecision, check, customType, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { AccessTokenScope, type KnowledgeHealthCounts, type ConnectorDocumentMetadata, ConnectorNetworkMode, ConnectorOriginKind, type ConnectorManifest, type ConnectorSettingValues, SyncRunStatus, SyncTrigger, ConnectorRunMode, type AgentEffort } from "@orca/protocol";
import { KnowledgeHintMode, KnowledgeHintStage, KnowledgeHintStatus, type KnowledgeHintEntry, KnowledgeAction, KnowledgeActorKind, KnowledgeConfidentiality, KnowledgeEdgeKind, KnowledgeKind, KnowledgeProactivity, KnowledgeReviewers, KnowledgeScope, KnowledgeShareWith, KnowledgeSourceKind, KnowledgeStatus, type ImageReview, type ReviewVerdict, AgentOutcome, type BoardAction, type BoardElementData, type BoardElementKind, type FileAuthor, AgentToolName, AuditAction, ModelProviderKind, type AuditTarget, SessionClient, ChangeSetStatus, ChatMessageKind, ChecksState, DEFAULT_JOB_LIMITS, HANDLE_PATTERN, type AgentLoginStatus, type HostCapability, type HostResources, HostStatus, LoginFlowState, LoginProvider, type ImageMimeType, JobOutputChunk, JobStatus, MergeMethod, type Mention, PermissionMode, type QuestionOption, PlanStatus, PullRequestState, RunnerPolicy, RunnerState, type ScheduleCatchUp, type ScheduleOverlap, type SchedulePausedReason, type ScheduleTrigger } from "@orca/protocol";

/** Registration mode of the instance (FR-SRV-14); `invite_only` is the default. */
export const registrationModeEnum = pgEnum("registration_mode", ["invite_only", "open"]);
export const workspaceRoleEnum = pgEnum("workspace_role", ["owner", "admin", "member"]);
/** Role that an invitation grants (not owner). */
export const invitationRoleEnum = pgEnum("invitation_role", ["member", "admin"]);

/** Values come from `AuditAction` in `@orca/protocol` so that protocol and database do not drift apart. */
export const hostStatusEnum = pgEnum("host_status", HostStatus.enum);
export const runnerPolicyEnum = pgEnum("runner_policy", RunnerPolicy.enum);
export const runnerStateEnum = pgEnum("runner_state", RunnerState.enum);

export const jobStatusEnum = pgEnum("job_status", JobStatus.enum);
export const chatMessageKindEnum = pgEnum("chat_message_kind", ChatMessageKind.enum);

export const auditActionEnum = pgEnum("audit_action", AuditAction.enum);
export const modelProviderKindEnum = pgEnum("model_provider_kind", ModelProviderKind.enum);
export const sessionClientEnum = pgEnum("session_client", SessionClient.enum);
export const agentToolEnum = pgEnum("agent_tool", AgentToolName.enum);
/** Permission mode of an agent (FR-TEAM-02); values from `PermissionMode` in `@orca/protocol`. */
export const permissionModeEnum = pgEnum("permission_mode", PermissionMode.enum);
/** State of a change set (FR-MERGE-03/04); values from `ChangeSetStatus`. */
export const changeSetStatusEnum = pgEnum("change_set_status", ChangeSetStatus.enum);
/** State of a pull request per repository (FR-CHAT-06); values from `PullRequestState`. */
export const checksStateEnum = pgEnum("checks_state", ChecksState.enum);
export const pullRequestStateEnum = pgEnum("pull_request_state", PullRequestState.enum);
/** Merge method of a project (FR-MERGE-03); values from `MergeMethod`. */
export const mergeMethodEnum = pgEnum("merge_method", MergeMethod.enum);
/** State of a coordinator plan (FR-KOOR-03); values from `PlanStatus`. */
export const planStatusEnum = pgEnum("plan_status", PlanStatus.enum);

/** Binary data (Postgres `bytea`) as a Node buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const instanceSettings = pgTable("instance_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  instanceName: text("instance_name").notNull(),
  publicUrl: text("public_url"),
  /** Set as soon as the setup wizard is finished. */
  setupCompletedAt: timestamptz("setup_completed_at"),
  registrationMode: registrationModeEnum("registration_mode").notNull().default("invite_only"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type InstanceSettings = typeof instanceSettings.$inferSelect;
export type NewInstanceSettings = typeof instanceSettings.$inferInsert;

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Always stored in lowercase. */
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    /** Handle for @mentions: derived from the display name, unique per instance. */
    handle: text("handle").notNull(),
    passwordHash: text("password_hash").notNull(),
    isInstanceAdmin: boolean("is_instance_admin").notNull().default(false),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("users_email_unique").on(table.email),
    uniqueIndex("users_handle_unique").on(table.handle),
    check("users_handle_format", sql`${table.handle} ~ '^[a-z0-9][a-z0-9-]{0,31}$'`),
    // Protects against an account being created with different capitalization.
    check("users_email_lowercase", sql`${table.email} = lower(${table.email})`),
  ],
);

export type User = typeof users.$inferSelect;

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 (hex) of the token in the cookie; the token itself is never stored. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
    /** Kind of client the session was signed in with (`web` or `app`), fixed at sign-in. */
    client: sessionClientEnum("client").notNull().default("web"),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId)],
);

export type Session = typeof sessions.$inferSelect;

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
});

export type Workspace = typeof workspaces.$inferSelect;

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: workspaceRoleEnum("role").notNull(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.userId] }), index("workspace_members_user_id_idx").on(table.userId)],
);

export type WorkspaceMember = typeof workspaceMembers.$inferSelect;

export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** SHA-256 (hex) of the token in the link; the token itself is never stored. */
    tokenHash: text("token_hash").notNull(),
    role: invitationRoleEnum("role").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at")
      .notNull()
      .default(sql`now() + interval '7 days'`),
    maxUses: integer("max_uses").notNull().default(1),
    useCount: integer("use_count").notNull().default(0),
    revokedAt: timestamptz("revoked_at"),
  },
  (table) => [
    uniqueIndex("invitations_token_hash_unique").on(table.tokenHash),
    index("invitations_workspace_id_idx").on(table.workspaceId),
    check("invitations_max_uses_positive", sql`${table.maxUses} >= 1`),
    check("invitations_use_count_within_max", sql`${table.useCount} >= 0 AND ${table.useCount} <= ${table.maxUses}`),
  ],
);

export type Invitation = typeof invitations.$inferSelect;

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    archivedAt: timestamptz("archived_at"),
    /** Counter for the running job number per project (`#142`). */
    jobCounter: integer("job_counter").notNull().default(0),
    /** Merge order of the repository aliases (FR-MERGE-04); those not named follow alphabetically. */
    mergeOrder: jsonb("merge_order").$type<string[]>().notNull().default([]),
    /** Merge method of the change sets (default `squash`). */
    mergeMethod: mergeMethodEnum("merge_method").notNull().default("squash"),
    /** Members may approve and merge change sets of their own jobs (default: no, FR-MERGE-03). */
    membersMayMerge: boolean("members_may_merge").notNull().default(false),
    /** Approval of coordinator plans by a human (FR-KOOR-03); default: required. */
    planApprovalRequired: boolean("plan_approval_required").notNull().default(true),
    /** How many of the project's jobs may run per runner at the same time (1 to 8); the instance upper limit also applies. */
    maxParallelJobs: integer("max_parallel_jobs").notNull().default(3),
    /** hello-orca merges finished change sets itself as soon as they are mergeable and the checks are green (default: off). */
    autoMerge: boolean("auto_merge").notNull().default(false),
    /** Remote work (writes from the mobile app) is allowed (default: yes); otherwise app sessions may only read. */
    remoteWorkAllowed: boolean("remote_work_allowed").notNull().default(true),
    /** Space of the project's Files in bytes; `null` = the instance default (`ORCA_PROJECT_FILES_MAX_BYTES`). */
    filesQuotaBytes: bigint("files_quota_bytes", { mode: "number" }),
    /** The coordinator may create, change and delete schedules (default: no). */
    coordinatorSchedules: boolean("coordinator_schedules").notNull().default(false),
  },
  (table) => [index("projects_workspace_id_idx").on(table.workspaceId)],
);

export type Project = typeof projects.$inferSelect;

export const projectRepositories = pgTable(
  "project_repositories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** https or ssh git URL without credentials; no secrets are stored. */
    url: text("url").notNull(),
    defaultBranch: text("default_branch").notNull().default("main"),
    /** Used as a folder name in the runner, hence strictly restricted. */
    alias: text("alias").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_repositories_project_alias_unique").on(table.projectId, table.alias),
    check("project_repositories_alias_format", sql`${table.alias} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`),
  ],
);

export type ProjectRepository = typeof projectRepositories.$inferSelect;

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    action: auditActionEnum("action").notNull(),
    target: jsonb("target").$type<AuditTarget>().notNull().default({}),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [index("audit_log_workspace_created_idx").on(table.workspaceId, table.createdAt)],
);

export type AuditLogEntry = typeof auditLog.$inferSelect;

/**
 * Machines of users with `orca-host` (FR-HOST-01..06). The database is the source of truth for the status;
 * the open WebSockets in memory are only transport objects (FR-SRV-04b).
 */
export const hosts = pgTable(
  "hosts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** SHA-256 (hex) of the host token; the token itself is never stored. */
    tokenHash: text("token_hash").notNull(),
    status: hostStatusEnum("status").notNull().default("offline"),
    capabilities: jsonb("capabilities").$type<HostCapability[]>().notNull().default([]),
    resources: jsonb("resources").$type<HostResources>(),
    version: text("version"),
    maxRunners: integer("max_runners").notNull().default(2),
    lastSeenAt: timestamptz("last_seen_at"),
    /** Sign-in status of the CLIs as the host reports it (never credentials); `null` as long as the host has reported none. */
    agentLogins: jsonb("agent_logins").$type<AgentLoginStatus[]>(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    revokedAt: timestamptz("revoked_at"),
  },
  (table) => [
    uniqueIndex("hosts_token_hash_unique").on(table.tokenHash),
    index("hosts_workspace_id_idx").on(table.workspaceId),
    index("hosts_owner_user_id_idx").on(table.ownerUserId),
    check("hosts_max_runners_positive", sql`${table.maxRunners} >= 1`),
  ],
);

export type Host = typeof hosts.$inferSelect;

export const loginProviderEnum = pgEnum("login_provider", LoginProvider.enum);
export const loginFlowStateEnum = pgEnum("login_flow_state", LoginFlowState.enum);

/**
 * Sign-in flows of the CLIs that a host's owner starts from the web UI. Only the link and device code of the
 * provider are stored here (both short-lived and without access); credentials and Claude's confirmation code never come here.
 * Finished flows are deleted after one hour.
 */
export const hostLoginFlows = pgTable(
  "host_login_flows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hostId: uuid("host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: loginProviderEnum("provider").notNull(),
    state: loginFlowStateEnum("state").notNull().default("starting"),
    url: text("url"),
    userCode: text("user_code"),
    needsCode: boolean("needs_code").notNull().default(false),
    error: text("error"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [index("host_login_flows_host_id_idx").on(table.hostId)],
);

export type HostLoginFlow = typeof hostLoginFlows.$inferSelect;

/** One-time tokens with which `orca-host join` creates a host (FR-HOST-01/02). */
export const hostRegistrationTokens = pgTable(
  "host_registration_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 (hex) of the token in the join link. */
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamptz("expires_at")
      .notNull()
      .default(sql`now() + interval '1 hour'`),
    usedAt: timestamptz("used_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("host_registration_tokens_token_hash_unique").on(table.tokenHash)],
);

export type HostRegistrationToken = typeof hostRegistrationTokens.$inferSelect;

/**
 * Reached usage limit of a CLI (capability) on a host: until `resetsAt` the scheduler starts no jobs
 * of this capability there. The time watchdog deletes expired rows and reschedules the affected projects.
 */
export const usageLimits = pgTable(
  "usage_limits",
  {
    hostId: uuid("host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "cascade" }),
    capability: text("capability").notNull(),
    resetsAt: timestamptz("resets_at").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.hostId, table.capability] })],
);

export type UsageLimit = typeof usageLimits.$inferSelect;

/** A runner is a Docker container per project on a host (FR-RUN-01/02). */
export const runners = pgTable(
  "runners",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    hostId: uuid("host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "cascade" }),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    policy: runnerPolicyEnum("policy").notNull().default("own_only"),
    state: runnerStateEnum("state").notNull().default("starting"),
    /** Error message of the host on `failed`. */
    error: text("error"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    stoppedAt: timestamptz("stopped_at"),
    lastHeartbeatAt: timestamptz("last_heartbeat_at"),
  },
  (table) => [index("runners_project_id_idx").on(table.projectId), index("runners_host_id_idx").on(table.hostId)],
);

export type Runner = typeof runners.$inferSelect;

const HANDLE_SQL = sql.raw(`'${HANDLE_PATTERN.source}'`);

/** Model provider of a workspace (FR-PROV-01): API key or compatible endpoint; the key is encrypted (`SecretBox`). */
export const modelProviders = pgTable(
  "model_providers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: modelProviderKindEnum("kind").notNull(),
    /** Own address of a compatible endpoint; `null` for the official APIs. */
    baseUrl: text("base_url"),
    /** Encrypted key (`enc:v1:…`); `null` without a key. */
    apiKey: text("api_key"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [index("model_providers_workspace_id_idx").on(table.workspaceId), uniqueIndex("model_providers_workspace_name_unique").on(table.workspaceId, table.name)],
);

export type ModelProviderRow = typeof modelProviders.$inferSelect;

/** Workspace-wide team template (FR-TEAM-01). */
export const teamTemplates = pgTable(
  "team_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    handle: text("handle").notNull(),
    task: text("task").notNull().default(""),
    goal: text("goal").notNull().default(""),
    description: text("description").notNull().default(""),
    workingMode: text("working_mode").notNull().default(""),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("team_templates_workspace_id_idx").on(table.workspaceId),
    uniqueIndex("team_templates_workspace_handle_unique").on(table.workspaceId, table.handle),
    check("team_templates_handle_format", sql`${table.handle} ~ ${HANDLE_SQL}`),
  ],
);

export type TeamTemplateRow = typeof teamTemplates.$inferSelect;

export const teamTemplateAgents = pgTable(
  "team_template_agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => teamTemplates.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    handle: text("handle").notNull(),
    rolePrompt: text("role_prompt").notNull().default(""),
    /** Freely definable capability (FR-HOST-03b), e.g. `claude`. */
    capability: text("capability").notNull(),
    /** Allowed repository aliases; empty = all. */
    repositoryAliases: jsonb("repository_aliases").$type<string[]>().notNull().default([]),
    /** Permission mode (default `edit`) and approved commands for `edit_and_run` (step 7a). */
    permissionMode: permissionModeEnum("permission_mode").notNull().default("edit"),
    allowedCommands: jsonb("allowed_commands").$type<string[]>().notNull().default([]),
    /** Model of the CLI (e.g. `sonnet`); `null` = the CLI's default. */
    model: text("model"),
    /** Reasoning effort of the CLI; `null` = the CLI's default. */
    effort: text("effort").$type<AgentEffort>(),
    /** Model provider (API key or endpoint); `null` = the CLI's login on the host. */
    providerId: uuid("provider_id").references(() => modelProviders.id, { onDelete: "set null" }),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    uniqueIndex("team_template_agents_template_handle_unique").on(table.templateId, table.handle),
    check("team_template_agents_handle_format", sql`${table.handle} ~ ${HANDLE_SQL}`),
  ],
);

export type TeamTemplateAgentRow = typeof teamTemplateAgents.$inferSelect;

/** Team of a project, as a copy of a template or created directly (FR-TEAM-03). */
export const projectTeams = pgTable(
  "project_teams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").references(() => teamTemplates.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    handle: text("handle").notNull(),
    task: text("task").notNull().default(""),
    goal: text("goal").notNull().default(""),
    description: text("description").notNull().default(""),
    workingMode: text("working_mode").notNull().default(""),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_teams_project_handle_unique").on(table.projectId, table.handle),
    check("project_teams_handle_format", sql`${table.handle} ~ ${HANDLE_SQL}`),
  ],
);

export type ProjectTeamRow = typeof projectTeams.$inferSelect;

export const projectAgents = pgTable(
  "project_agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => projectTeams.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    handle: text("handle").notNull(),
    rolePrompt: text("role_prompt").notNull().default(""),
    capability: text("capability").notNull(),
    repositoryAliases: jsonb("repository_aliases").$type<string[]>().notNull().default([]),
    /** Permission mode (default `edit`) and approved commands for `edit_and_run` (step 7a). */
    permissionMode: permissionModeEnum("permission_mode").notNull().default("edit"),
    allowedCommands: jsonb("allowed_commands").$type<string[]>().notNull().default([]),
    /** Model of the CLI (e.g. `sonnet`); `null` = the CLI's default. */
    model: text("model"),
    /** Reasoning effort of the CLI; `null` = the CLI's default. */
    effort: text("effort").$type<AgentEffort>(),
    /** Model provider (API key or endpoint); `null` = the CLI's login on the host. */
    providerId: uuid("provider_id").references(() => modelProviders.id, { onDelete: "set null" }),
    position: integer("position").notNull().default(0),
    /** The project's coordinator (FR-KOOR-01): exactly one per project, not deletable, fixed rights. */
    coordinator: boolean("coordinator").notNull().default(false),
  },
  (table) => [
    uniqueIndex("project_agents_project_handle_unique").on(table.projectId, table.handle),
    uniqueIndex("project_agents_project_coordinator_unique").on(table.projectId).where(sql`${table.coordinator}`),
    index("project_agents_team_id_idx").on(table.teamId),
    check("project_agents_handle_format", sql`${table.handle} ~ ${HANDLE_SQL}`),
  ],
);

export type ProjectAgentRow = typeof projectAgents.$inferSelect;

/**
 * A project's separate chats besides the main chat. A fork inherits the history of its origin up to the message
 * `forkedFromSeq` (read only, not copied); `forkedFromChatId` `null` means: forked from the main chat.
 */
export const projectChats = pgTable(
  "project_chats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    forkedFromChatId: uuid("forked_from_chat_id").references((): AnyPgColumn => projectChats.id, { onDelete: "set null" }),
    /** The last inherited message (for display) and its `seq`; both `null` for a new, empty chat. */
    forkedFromMessageId: uuid("forked_from_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    forkedFromSeq: bigint("forked_from_seq", { mode: "number" }),
    /** The title is still the default one; a human's first own message then gives the chat its title. */
    autoTitle: boolean("auto_title").notNull().default(true),
    archivedAt: timestamptz("archived_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    lastMessageAt: timestamptz("last_message_at").notNull().defaultNow(),
  },
  (table) => [index("project_chats_project_idx").on(table.projectId)],
);

export type ProjectChatRow = typeof projectChats.$inferSelect;

/** Messages of the project chat (FR-CHAT-01..04). */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Running order; serves as a stable cursor for pagination. */
    seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** `null` = main channel; otherwise the root message of the job thread. */
    threadId: uuid("thread_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    /** Separate chat the message belongs to; `null` = main chat. Replies in threads carry the chat of their root. */
    chatId: uuid("chat_id").references((): AnyPgColumn => projectChats.id, { onDelete: "cascade" }),
    kind: chatMessageKindEnum("kind").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    authorAgentId: uuid("author_agent_id").references(() => projectAgents.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    mentions: jsonb("mentions").$type<Mention[]>().notNull().default([]),
    jobId: uuid("job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("chat_messages_seq_unique").on(table.seq),
    index("chat_messages_project_thread_seq_idx").on(table.projectId, table.threadId, table.seq),
    index("chat_messages_thread_id_idx").on(table.threadId),
    index("chat_messages_project_chat_seq_idx").on(table.projectId, table.chatId, table.seq),
  ],
);

export type ChatMessageRow = typeof chatMessages.$inferSelect;

/** Images on messages (`post_image`); the bytes live in the database, delivery checks the project. */
export const messageAttachments = pgTable(
  "message_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    mimeType: text("mime_type").$type<ImageMimeType>().notNull(),
    fileName: text("file_name").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    data: bytea("data").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [index("message_attachments_message_id_idx").on(table.messageId)],
);

export type MessageAttachmentRow = typeof messageAttachments.$inferSelect;

/** Task for an agent (FR-JOB-01..04). Every job has its thread; the triggering message is the root. */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Running number per project. */
    number: integer("number").notNull(),
    agentId: uuid("agent_id").references(() => projectAgents.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => projectTeams.id, { onDelete: "set null" }),
    /** Names at the time of creation so that the job stays readable after the agent is deleted. */
    agentHandle: text("agent_handle").notNull(),
    agentName: text("agent_name").notNull(),
    teamName: text("team_name").notNull(),
    /** Capability the agent needed at the time of creation (FR-JOB-03). */
    capability: text("capability").notNull(),
    /** Permissions of the agent at the time of creation (step 7a); later changes do not affect the job. */
    permissionMode: permissionModeEnum("permission_mode").notNull().default("edit"),
    allowedCommands: jsonb("allowed_commands").$type<string[]>().notNull().default([]),
    /** Model of the agent at the time of creation; `null` = the CLI's default. */
    model: text("model"),
    /** Reasoning effort of the agent at the time of creation; `null` = the CLI's default. */
    effort: text("effort").$type<AgentEffort>(),
    /** Model provider of the agent at the time of creation; `null` = the CLI's login on the host (or the provider was deleted). */
    providerId: uuid("provider_id").references(() => modelProviders.id, { onDelete: "set null" }),
    /** Prompt parts at the time of creation; later changes to the team do not affect existing jobs. */
    teamPrompt: text("team_prompt").notNull().default(""),
    agentPrompt: text("agent_prompt").notNull().default(""),
    instruction: text("instruction").notNull(),
    repositoryAliases: jsonb("repository_aliases").$type<string[]>().notNull().default([]),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    priority: integer("priority").notNull().default(0),
    status: jobStatusEnum("status").notNull().default("queued"),
    runnerId: uuid("runner_id").references(() => runners.id, { onDelete: "set null" }),
    queueReason: text("queue_reason"),
    /**
     * The request of an answered question or review whose answer is held back until the runner has a free slot; the job
     * stays `waiting_for_input` and is shown as waiting in the queue. `null` otherwise.
     */
    resumeRequestId: uuid("resume_request_id"),
    /** The job is waiting because the CLI on this host is signed out; set on deferral, cleared on the next assignment. */
    waitingForLogin: jsonb("waiting_for_login").$type<{ hostId: string; hostName: string; provider: LoginProvider }>(),
    /** The job waits for usage until this time; `null` if it is not waiting because of a usage limit. */
    usageLimitUntil: timestamptz("usage_limit_until"),
    /** What the job is currently working on ("Reading README.md"), from the live output; `null` before the first output block. */
    activity: text("activity"),
    error: text("error"),
    /** Set by `report_blocked`: the run then ends as failed with this reason instead of as succeeded. */
    blockedReason: text("blocked_reason"),
    threadRootMessageId: uuid("thread_root_message_id")
      .notNull()
      .references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    /** Chat the job comes from (`null` = main chat); notices about the job land there. */
    chatId: uuid("chat_id").references((): AnyPgColumn => projectChats.id, { onDelete: "set null" }),
    branch: text("branch").notNull(),
    /** Closed by the coordinator (`close_job`/`close_plan`): done, replaced or no longer needed. */
    closedAt: timestamptz("closed_at"),
    closeReason: text("close_reason"),
    /** Flow archived in the "Jobs" tab (display only, does not affect the job). */
    flowArchivedAt: timestamptz("flow_archived_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    startedAt: timestamptz("started_at"),
    finishedAt: timestamptz("finished_at"),
    /** Time of the last assignment to a runner; basis of the time limit (FR-JOB-09). */
    assignedAt: timestamptz("assigned_at"),
    /** Time limit and round limit at the time of creation (FR-JOB-09). */
    timeoutMs: integer("timeout_ms").notNull().default(DEFAULT_JOB_LIMITS.timeoutMs),
    maxTurns: integer("max_turns").notNull().default(DEFAULT_JOB_LIMITS.maxTurns),
    /** Final report of the CLI (shortened), if the host reported one. */
    summary: text("summary"),
    /**
     * Attempt of the job (from 1). A retry keeps the job's number and counts up here so that "#19" stays unique across all
     * attempts; each attempt is its own row with its own thread.
     */
    attempt: integer("attempt").notNull().default(1),
    /** On a retry (FR-JOB-10) the previous attempt. */
    retryOfJobId: uuid("retry_of_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** Conflict job (FR-MERGE-05): the host checks out the existing remote branch instead of creating it anew. */
    existingBranch: boolean("existing_branch").notNull().default(false),
    /** Coordinator job (FR-KOOR-02): it delivers a plan instead of code, see `propose_plan`. */
    coordinator: boolean("coordinator").notNull().default(false),
    /** The job that placed this task via `request_job` (FR-MCP-04); `null` for tasks from humans. */
    requestedByJobId: uuid("requested_by_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /**
     * Coordinator run that placed tasks via `request_job`: when hello-orca handed their results back to the coordinator
     * (a continuation in the same thread). `null` as long as that has not happened; set once so it happens only once.
     */
    reportedBackAt: timestamptz("reported_back_at"),
    /** Depth of the chain of `request_job` tasks (0 = from a human); at most 3 (FR-MCP-04). */
    requestDepth: integer("request_depth").notNull().default(0),
    /** Failure analysis of the coordinator: the failed job this coordinator run takes care of. */
    recoversJobId: uuid("recovers_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /**
     * Approval by the coordinator: the job whose change set this coordinator run assesses (merge or ask a
     * human).
     */
    reviewsJobId: uuid("reviews_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** Session of the CLI (Claude) with which a new attempt or follow-up task can continue; reported by the host. */
    sessionId: text("session_id"),
    /** The job whose session this job continues (follow-up task or new attempt); plugin "Resume session". */
    continuesJobId: uuid("continues_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** Costs and tokens of the run (plugin "Costs and tokens"); `null` as long as the CLI has reported nothing. */
    costUsd: doublePrecision("cost_usd"),
    inputTokens: bigint("input_tokens", { mode: "number" }),
    outputTokens: bigint("output_tokens", { mode: "number" }),
    cacheTokens: bigint("cache_tokens", { mode: "number" }),
    /** The part of `cacheTokens` that was written to the cache; `null` = unknown. */
    cacheWriteTokens: bigint("cache_write_tokens", { mode: "number" }),
    /** Size of the conversation at the end of the run (decides whether it is resumed); `null` = unknown. */
    contextTokens: bigint("context_tokens", { mode: "number" }),
    /** Verify loop ("Verify loop" plugin): green/red, repair rounds and command; `null` if nothing was checked. */
    verifyOk: boolean("verify_ok"),
    verifyRepairRounds: integer("verify_repair_rounds"),
    verifyCommand: text("verify_command"),
    verifyOutput: text("verify_output"),
    /**
     * Loop protection: the first job of the automatic chain this job belongs to; `null` if a human started the job (it
     * is then the root of its own chain).
     */
    chainRootJobId: uuid("chain_root_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** On the root job: how often a human continued the chain after a limit (the limits apply once more each time). */
    chainExtensions: integer("chain_extensions").notNull().default(0),
    /** The job waits because its chain has reached a limit; set by the scheduler, cleared on "continue". */
    chainHeldAt: timestamptz("chain_held_at"),
    /** The schedule that started the job (recurring job); `null` for all other jobs. */
    scheduleId: uuid("schedule_id").references((): AnyPgColumn => projectSchedules.id, { onDelete: "set null" }),
  },
  (table) => [
    index("jobs_schedule_idx").on(table.scheduleId, table.createdAt),
    uniqueIndex("jobs_project_number_attempt_unique").on(table.projectId, table.number, table.attempt),
    uniqueIndex("jobs_thread_root_unique").on(table.threadRootMessageId),
    index("jobs_project_status_idx").on(table.projectId, table.status),
    index("jobs_runner_id_idx").on(table.runnerId),
    index("jobs_recovers_job_idx").on(table.recoversJobId),
    index("jobs_reviews_job_idx").on(table.reviewsJobId),
    index("jobs_chain_root_idx").on(table.chainRootJobId),
  ],
);

export type JobRow = typeof jobs.$inferSelect;

/** Live output of a job in blocks (FR-JOB-06). `seq` is unique per job; duplicates after a reconnect are dropped (FR-SRV-09). */
export const jobOutput = pgTable(
  "job_output",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    chunks: jsonb("chunks").$type<JobOutputChunk[]>().notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "job_output_job_seq_pk", columns: [table.jobId, table.seq] })],
);

export type JobOutputRow = typeof jobOutput.$inferSelect;

/** Result per repository of a job: the change set (FR-MERGE-01/02, FR-AUD-01). */
export const jobRepositories = pgTable(
  "job_repositories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    alias: text("alias").notNull(),
    branch: text("branch").notNull(),
    pushed: boolean("pushed").notNull(),
    commitCount: integer("commit_count").notNull().default(0),
    pullRequestUrl: text("pull_request_url"),
    compareUrl: text("compare_url"),
    error: text("error"),
    /** Number of the pull request (from the URL); `null` without a PR. */
    prNumber: integer("pr_number"),
    /** State of the PR; `null` without a PR (FR-CHAT-06). */
    prState: pullRequestStateEnum("pr_state"),
    /** GitHub mergeability; `null` as long as unknown. */
    mergeable: boolean("mergeable"),
    /** Summary of the PR's checks; `null` as long as the host has not reported them (older host or no query yet). */
    checks: checksStateEnum("checks"),
    mergeCommitSha: text("merge_commit_sha"),
    mergeError: text("merge_error"),
    /** Position in the merge order; set on approval (FR-MERGE-04). */
    mergeOrder: integer("merge_order"),
  },
  (table) => [uniqueIndex("job_repositories_job_alias_unique").on(table.jobId, table.alias)],
);

export type JobRepositoryRow = typeof jobRepositories.$inferSelect;

/**
 * Change set of a job (FR-MERGE-02/03): the PRs of a job's repositories as a unit that are approved and
 * merged together (FR-MERGE-04: all or nothing, errors as `partially_merged` with details).
 */
export const changeSets = pgTable(
  "change_sets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    status: changeSetStatusEnum("status").notNull().default("open"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamptz("approved_at"),
    mergedAt: timestamptz("merged_at"),
    /** Reason or note on the last merge run (English). */
    error: text("error"),
    /** Last reason why auto-merge does not apply and was reported in the main chat; prevents repetitions. */
    autoMergeNotice: text("auto_merge_notice"),
    /** Without auto-merge: when a human or the coordinator was asked to approve; `null` = not yet, or no longer ready. */
    approvalRequestedAt: timestamptz("approval_requested_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("change_sets_job_unique").on(table.jobId)],
);

export type ChangeSetRow = typeof changeSets.$inferSelect;

/**
 * Tool calls of a job from the runner (FR-MCP-02/03/05). The key (job, request) deduplicates retries
 * after a reconnect (the host resends unanswered requests). `outcome` is `null` as long as the request is open
 * (e.g. a question without an answer); after that the same answer is delivered again.
 */
export const agentRequests = pgTable(
  "agent_requests",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull(),
    tool: agentToolEnum("tool").notNull(),
    outcome: jsonb("outcome").$type<AgentOutcome>(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    completedAt: timestamptz("completed_at"),
  },
  (table) => [primaryKey({ name: "agent_requests_job_request_pk", columns: [table.jobId, table.requestId] })],
);

export type AgentRequestRow = typeof agentRequests.$inferSelect;

/**
 * Questions from an agent to a human (FR-MCP-03). A question is open as long as neither `answered_at` nor `closed_at`
 * is set. The question itself is in the thread as an agent message (`message_id`); at most one is open per job.
 */
export const agentQuestions = pgTable(
  "agent_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    requestId: uuid("request_id").notNull(),
    messageId: uuid("message_id")
      .notNull()
      .references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    /** The human's answer message in the thread. */
    answeredMessageId: uuid("answered_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    answeredAt: timestamptz("answered_at"),
    /** Set if the job ends or is cancelled before an answer. */
    closedAt: timestamptz("closed_at"),
    /** When the answer reached the agent (after waiting for a free slot); basis for the time limit. */
    resumedAt: timestamptz("resumed_at"),
    /** Predefined answers (2 to 4); empty for a question without options. */
    options: jsonb("options").$type<QuestionOption[]>().notNull().default([]),
    /** Index of the recommended option. */
    recommended: integer("recommended"),
    /** Copy of the question in the main chat; it can be answered there too. */
    mainMessageId: uuid("main_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    /** Index of the chosen option; `null` for a free answer. */
    answerChoice: integer("answer_choice"),
    /** Free text of the answer, as humans wrote it. */
    answerText: text("answer_text"),
    /** Display name of the human who answered, at the time of the answer. */
    answeredByName: text("answered_by_name"),
    /** Image review (`request_review`): the images and the reference at the time of the request; `null` for an ordinary question. */
    review: jsonb("review").$type<Pick<ImageReview, "reference" | "images">>(),
    /** One verdict per image once reviewed with the review card. */
    reviewVerdicts: jsonb("review_verdicts").$type<ReviewVerdict[]>(),
  },
  (table) => [
    uniqueIndex("agent_questions_job_request_unique").on(table.jobId, table.requestId),
    uniqueIndex("agent_questions_message_unique").on(table.messageId),
    uniqueIndex("agent_questions_main_message_unique").on(table.mainMessageId),
    index("agent_questions_job_open_idx").on(table.jobId, table.answeredAt, table.closedAt),
  ],
);

export type AgentQuestionRow = typeof agentQuestions.$inferSelect;

/**
 * Dependencies between jobs (FR-JOB-12): the job `job_id` only starts once `depends_on_job_id` succeeded.
 * Cycles are prevented on creation (plans and `request_job` only create forward edges).
 */
export const jobDependencies = pgTable(
  "job_dependencies",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    dependsOnJobId: uuid("depends_on_job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ name: "job_dependencies_pk", columns: [table.jobId, table.dependsOnJobId] }),
    index("job_dependencies_depends_on_idx").on(table.dependsOnJobId),
    check("job_dependencies_not_self", sql`${table.jobId} <> ${table.dependsOnJobId}`),
  ],
);

/** A coordinator plan (FR-KOOR-03): proposal in the coordinator job's thread, approval, execution and result. */
export const plans = pgTable(
  "plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    coordinatorJobId: uuid("coordinator_job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    /** The message that shows the plan in the thread. */
    messageId: uuid("message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    /** The pointer to the plan in the main channel; there the chat shows the same plan card with approval. */
    pointerMessageId: uuid("pointer_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    status: planStatusEnum("status").notNull().default("proposed"),
    summary: text("summary").notNull(),
    /** Numbers of jobs or plans that must be merged before the tasks start (`plans/start-gate.ts`). */
    startAfter: jsonb("start_after").$type<number[]>().notNull().default([]),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamptz("approved_at"),
    /** Closed by the coordinator (`close_plan`) because the work was done otherwise or became obsolete. */
    closedAt: timestamptz("closed_at"),
    closeReason: text("close_reason"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("plans_coordinator_job_unique").on(table.coordinatorJobId),
    uniqueIndex("plans_message_unique").on(table.messageId),
    uniqueIndex("plans_pointer_message_unique").on(table.pointerMessageId),
    index("plans_project_status_idx").on(table.projectId, table.status),
  ],
);

export type PlanRow = typeof plans.$inferSelect;

/** Subtask of a plan; `job_id` is set as soon as the plan is approved and the job is created. */
export const planTasks = pgTable(
  "plan_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    /** Handle of the team or agent as proposed (resolved on approval). */
    target: text("target").notNull(),
    instruction: text("instruction").notNull(),
    repositoryAliases: jsonb("repository_aliases").$type<string[]>().notNull().default([]),
    /** Keys of the predecessor subtasks. */
    dependsOn: jsonb("depends_on").$type<string[]>().notNull().default([]),
    position: integer("position").notNull().default(0),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
  },
  (table) => [uniqueIndex("plan_tasks_plan_key_unique").on(table.planId, table.key), index("plan_tasks_job_idx").on(table.jobId)],
);

export type PlanTaskRow = typeof planTasks.$inferSelect;

/**
 * Files of a project: shared files of the runners and humans. The bytes are on the server's disk
 * (`<ORCA_DATA_DIR>/files/<project_id>/<storage_key>`); an overwrite creates a new `storage_key` and removes
 * the old one only after the commit. A path is unique per project.
 */
export const projectFiles = pgTable(
  "project_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    storageKey: uuid("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    /** Last written by a human … */
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** … or by an agent in a job (the number stays even if the job is deleted). */
    updatedByJobId: uuid("updated_by_job_id").references(() => jobs.id, { onDelete: "set null" }),
    updatedByJobNumber: integer("updated_by_job_number"),
    /** Display name at the time of writing (human or agent). */
    updatedByName: text("updated_by_name").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("project_files_project_path_unique").on(table.projectId, table.path)],
);

export type ProjectFileRow = typeof projectFiles.$inferSelect;

/**
 * Files that a human attached to a message. The bytes are in Files (`project_files`); path, name,
 * type and size are recorded on sending so that the message stays readable if the file is deleted.
 */
export const messageFiles = pgTable(
  "message_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    fileId: uuid("file_id").references(() => projectFiles.id, { onDelete: "set null" }),
    position: integer("position").notNull(),
    path: text("path").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [index("message_files_message_id_idx").on(table.messageId), index("message_files_file_id_idx").on(table.fileId)],
);

export type MessageFileRow = typeof messageFiles.$inferSelect;

/** Boards of a project (at least one; the oldest is the default board). Names are unique per project, case-insensitive. */
export const boards = pgTable(
  "boards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [index("boards_project_idx").on(table.projectId, table.createdAt), uniqueIndex("boards_project_name_unique").on(table.projectId, sql`lower(${table.name})`)],
);

export type BoardRow = typeof boards.$inferSelect;

/** Elements of a board. Content as JSON (`BoardElementData`), author as `FileAuthor`. */
export const boardElements = pgTable(
  "board_elements",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    kind: text("kind").$type<BoardElementKind>().notNull(),
    data: jsonb("data").$type<BoardElementData>().notNull(),
    z: integer("z").notNull(),
    createdBy: jsonb("created_by").$type<FileAuthor>().notNull(),
    updatedBy: jsonb("updated_by").$type<FileAuthor>().notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [index("board_elements_board_idx").on(table.boardId, table.z), index("board_elements_project_idx").on(table.projectId)],
);

export type BoardElementRow = typeof boardElements.$inferSelect;

/** History of a board: one row per operation; `seq` is running per board and serves as the version. */
export const boardEvents = pgTable(
  "board_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    action: text("action").$type<BoardAction>().notNull(),
    elementId: uuid("element_id").notNull(),
    kind: text("kind").$type<BoardElementKind>().notNull(),
    actor: jsonb("actor").$type<FileAuthor>().notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("board_events_board_seq_unique").on(table.boardId, table.seq), index("board_events_project_idx").on(table.projectId)],
);

export type BoardEventRow = typeof boardEvents.$inferSelect;

/** State of a harness plugin per project (plugin system); without a row the catalog's defaults apply. */
export const projectHarnessPlugins = pgTable(
  "project_harness_plugins",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    pluginId: text("plugin_id").notNull(),
    enabled: boolean("enabled").notNull(),
    /** Configuration, checked by the plugin's schema (see `HARNESS_CONFIG_SCHEMAS`); secrets are stored here in plaintext and never leave the server via the API. */
    config: jsonb("config").$type<unknown>().notNull().default({}),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [primaryKey({ name: "project_harness_plugins_pk", columns: [table.projectId, table.pluginId] })],
);

export type ProjectHarnessPluginRow = typeof projectHarnessPlugins.$inferSelect;

/**
 * Schedules: recurring jobs per project. The scheduler starts every schedule whose `nextRunAt` has passed and then
 * computes the next time; a conditional update on `nextRunAt` makes sure that with several servers exactly one starts.
 */
export const projectSchedules = pgTable(
  "project_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    instruction: text("instruction").notNull(),
    /** Handle of an agent or team, without `@`. */
    target: text("target").notNull(),
    trigger: jsonb("trigger").$type<ScheduleTrigger>().notNull(),
    timezone: text("timezone").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    overlap: text("overlap").$type<ScheduleOverlap>().notNull().default("skip"),
    catchUp: text("catch_up").$type<ScheduleCatchUp>().notNull().default("once"),
    pauseAfterFailures: integer("pause_after_failures").notNull().default(3),
    /** Set when the scheduler switched the schedule off itself. */
    pausedReason: text("paused_reason").$type<SchedulePausedReason>(),
    /** Failed runs only count from here on (set when switching on or changing). */
    failuresSince: timestamptz("failures_since").notNull().defaultNow(),
    /** Next planned start; `null` = not yet computed (new or migrated) or switched off. */
    nextRunAt: timestamptz("next_run_at"),
    lastRunAt: timestamptz("last_run_at"),
    lastSkipReason: text("last_skip_reason"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Created by the coordinator (`save_schedule`). */
    createdByCoordinator: boolean("created_by_coordinator").notNull().default(false),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [index("project_schedules_project_idx").on(table.projectId), index("project_schedules_due_idx").on(table.enabled, table.nextRunAt)],
);

export type ProjectScheduleRow = typeof projectSchedules.$inferSelect;


// ---------------------------------------------------------------- Knowledge base

/** Values come from the knowledge enums in `@orca/protocol`. */
export const knowledgeScopeEnum = pgEnum("knowledge_scope", KnowledgeScope.enum);
export const knowledgeKindEnum = pgEnum("knowledge_kind", KnowledgeKind.enum);
export const knowledgeStatusEnum = pgEnum("knowledge_status", KnowledgeStatus.enum);
export const knowledgeConfidentialityEnum = pgEnum("knowledge_confidentiality", KnowledgeConfidentiality.enum);
export const knowledgeSourceKindEnum = pgEnum("knowledge_source_kind", KnowledgeSourceKind.enum);
export const knowledgeEdgeKindEnum = pgEnum("knowledge_edge_kind", KnowledgeEdgeKind.enum);
export const knowledgeActionEnum = pgEnum("knowledge_action", KnowledgeAction.enum);
export const knowledgeActorKindEnum = pgEnum("knowledge_actor_kind", KnowledgeActorKind.enum);
export const knowledgeProactivityEnum = pgEnum("knowledge_proactivity", KnowledgeProactivity.enum);
export const knowledgeReviewersEnum = pgEnum("knowledge_reviewers", KnowledgeReviewers.enum);
export const knowledgeShareWithEnum = pgEnum("knowledge_share_with", KnowledgeShareWith.enum);

/** PostgreSQL full-text search vector. */
const tsvector = customType<{ data: string; driverData: string }>({ dataType: () => "tsvector" });

/**
 * A knowledge base: one for the instance, one per workspace, one per project (created on first use). Deleting the
 * workspace or project deletes the base with its entries.
 */
export const knowledgeBases = pgTable(
  "knowledge_bases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scope: knowledgeScopeEnum("scope").notNull(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("knowledge_bases_instance_unique").on(table.scope).where(sql`${table.scope} = 'instance'`),
    uniqueIndex("knowledge_bases_workspace_unique").on(table.workspaceId).where(sql`${table.scope} = 'workspace'`),
    uniqueIndex("knowledge_bases_project_unique").on(table.projectId).where(sql`${table.scope} = 'project'`),
    check(
      "knowledge_bases_scope_owner",
      sql`(${table.scope} = 'instance' AND ${table.workspaceId} IS NULL AND ${table.projectId} IS NULL) OR (${table.scope} = 'workspace' AND ${table.workspaceId} IS NOT NULL AND ${table.projectId} IS NULL) OR (${table.scope} = 'project' AND ${table.projectId} IS NOT NULL AND ${table.workspaceId} IS NULL)`,
    ),
  ],
);

export type KnowledgeBaseRow = typeof knowledgeBases.$inferSelect;

/** An entry of a knowledge base. `search` is a generated tsvector over title, body and tags (config `simple`). */
export const knowledgeEntries = pgTable(
  "knowledge_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    baseId: uuid("base_id")
      .notNull()
      .references(() => knowledgeBases.id, { onDelete: "cascade" }),
    kind: knowledgeKindEnum("kind").notNull(),
    status: knowledgeStatusEnum("status").notNull().default("proposed"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    /** 0 to 1; `null` = unknown. */
    confidence: doublePrecision("confidence"),
    confidentiality: knowledgeConfidentialityEnum("confidentiality").notNull().default("normal"),
    validFrom: timestamptz("valid_from"),
    validUntil: timestamptz("valid_until"),
    supersededBy: uuid("superseded_by").references((): AnyPgColumn => knowledgeEntries.id, { onDelete: "set null" }),
    createdByKind: knowledgeActorKindEnum("created_by_kind").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdByJobId: uuid("created_by_job_id").references(() => jobs.id, { onDelete: "set null" }),
    /** Name at the time ("Agent (job #12)" for agents). */
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
    /** Knowledge maintenance flagged the entry as probably outdated; cleared by an edit, an approval or a status change. */
    flaggedReason: text("flagged_reason"),
    flaggedAt: timestamptz("flagged_at"),
    /** When knowledge maintenance last checked the entry against its sources (it is not checked again before its sources change). */
    maintenanceCheckedAt: timestamptz("maintenance_checked_at"),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('simple'::regconfig, coalesce(title, '') || ' ' || coalesce(body, '') || ' ' || knowledge_tags_text(tags))`),
  },
  (table) => [
    index("knowledge_entries_base_status_idx").on(table.baseId, table.status),
    index("knowledge_entries_search_idx").using("gin", table.search),
    check("knowledge_entries_confidence_range", sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`),
  ],
);

export type KnowledgeEntryRow = typeof knowledgeEntries.$inferSelect;

/** Where an entry comes from (several per entry). */
export const knowledgeSources = pgTable(
  "knowledge_sources",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => knowledgeEntries.id, { onDelete: "cascade" }),
    kind: knowledgeSourceKindEnum("kind").notNull(),
    ref: text("ref").notNull(),
    url: text("url"),
    excerpt: text("excerpt"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [index("knowledge_sources_entry_idx").on(table.entryId), index("knowledge_sources_kind_ref_idx").on(table.kind, table.ref)],
);

export type KnowledgeSourceRow = typeof knowledgeSources.$inferSelect;

/** A typed relation between two entries. */
export const knowledgeEdges = pgTable(
  "knowledge_edges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fromId: uuid("from_id")
      .notNull()
      .references(() => knowledgeEntries.id, { onDelete: "cascade" }),
    toId: uuid("to_id")
      .notNull()
      .references(() => knowledgeEntries.id, { onDelete: "cascade" }),
    kind: knowledgeEdgeKindEnum("kind").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("knowledge_edges_unique").on(table.fromId, table.toId, table.kind),
    index("knowledge_edges_to_idx").on(table.toId),
    check("knowledge_edges_no_self", sql`${table.fromId} <> ${table.toId}`),
  ],
);

export type KnowledgeEdgeRow = typeof knowledgeEdges.$inferSelect;

/** Append-only history of an entry. */
export const knowledgeHistory = pgTable(
  "knowledge_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => knowledgeEntries.id, { onDelete: "cascade" }),
    at: timestamptz("at").notNull().defaultNow(),
    actorKind: knowledgeActorKindEnum("actor_kind").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    actorJobId: uuid("actor_job_id").references(() => jobs.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull().default(""),
    action: knowledgeActionEnum("action").notNull(),
    note: text("note"),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>(),
  },
  (table) => [index("knowledge_history_entry_idx").on(table.entryId, table.at)],
);

export type KnowledgeHistoryRow = typeof knowledgeHistory.$inferSelect;

/** Knowledge settings of a project (a row is created on first change; without one the defaults apply). */
export const projectKnowledgeSettings = pgTable("project_knowledge_settings", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  proactivity: knowledgeProactivityEnum("proactivity").notNull().default("silent"),
  trustedSources: knowledgeSourceKindEnum("trusted_sources").array().notNull().default(sql`ARRAY['repo_file','human_answer','chat_message']::knowledge_source_kind[]`),
  reviewers: knowledgeReviewersEnum("reviewers").notNull().default("owner_admin"),
  shareWith: knowledgeShareWithEnum("share_with").notNull().default("none"),
  shareProjectIds: uuid("share_project_ids").array().notNull().default(sql`'{}'::uuid[]`),
  reviewCountsAsWaiting: boolean("review_counts_as_waiting").notNull().default(true),
  lastScanJobId: uuid("last_scan_job_id").references(() => jobs.id, { onDelete: "set null" }),
  lastScanAt: timestamptz("last_scan_at"),
  /** How many entries a hint or a question names at most. */
  maxHints: integer("max_hints").notNull().default(3),
  /** Entries never suggested again in this project ("Never for this project"). */
  suppressedEntryIds: uuid("suppressed_entry_ids").array().notNull().default(sql`'{}'::uuid[]`),
  /** Knowledge maintenance ("Wissenspflege", stage 3): opt-in, every `maintenanceIntervalDays` days. */
  maintenanceEnabled: boolean("maintenance_enabled").notNull().default(false),
  maintenanceIntervalDays: integer("maintenance_interval_days").notNull().default(7),
  /** Who switched it on: the maintenance jobs run on behalf of this person (runner policies need a creator). */
  maintenanceUserId: uuid("maintenance_user_id").references(() => users.id, { onDelete: "set null" }),
  maintenanceLastRunAt: timestamptz("maintenance_last_run_at"),
  maintenanceLastJobId: uuid("maintenance_last_job_id").references(() => jobs.id, { onDelete: "set null" }),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

export type ProjectKnowledgeSettingsRow = typeof projectKnowledgeSettings.$inferSelect;

export const knowledgeHintModeEnum = pgEnum("knowledge_hint_mode", KnowledgeHintMode.enum);
export const knowledgeHintStageEnum = pgEnum("knowledge_hint_stage", KnowledgeHintStage.enum);
export const knowledgeHintStatusEnum = pgEnum("knowledge_hint_status", KnowledgeHintStatus.enum);

/**
 * A proactive "Related knowledge" card or knowledge question in the chat (stage 2): the entries that matched a request, a
 * plan or a job start, and, for a question, the answer. The card is a chat message of kind `system` (`message_id`).
 */
export const knowledgeHints = pgTable(
  "knowledge_hints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    /** The thread the card belongs to (the request that started the work). */
    threadId: uuid("thread_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    mode: knowledgeHintModeEnum("mode").notNull(),
    stage: knowledgeHintStageEnum("stage").notNull(),
    status: knowledgeHintStatusEnum("status").notNull(),
    entries: jsonb("entries").$type<KnowledgeHintEntry[]>().notNull(),
    appliedEntryIds: uuid("applied_entry_ids").array().notNull().default(sql`'{}'::uuid[]`),
    answeredByName: text("answered_by_name"),
    answeredAt: timestamptz("answered_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("knowledge_hints_message_unique").on(table.messageId), index("knowledge_hints_thread_idx").on(table.threadId)],
);

export type KnowledgeHintRow = typeof knowledgeHints.$inferSelect;


// ---------------------------------------------------------------- Knowledge connectors (stage 3)

export const connectorOriginEnum = pgEnum("connector_origin", ConnectorOriginKind.enum);
export const connectorNetworkModeEnum = pgEnum("connector_network_mode", ConnectorNetworkMode.enum);
export const syncTriggerEnum = pgEnum("knowledge_sync_trigger", SyncTrigger.enum);
export const syncRunStatusEnum = pgEnum("knowledge_sync_status", SyncRunStatus.enum);
export const connectorRunModeEnum = pgEnum("knowledge_sync_mode", ConnectorRunMode.enum);

/**
 * Registry of connectors: the built-in ones (seeded at start) and external ones an instance admin approved with exact package
 * spec, version and integrity hash. Revoking keeps the row (sources keep their settings but cannot sync).
 */
export const knowledgeConnectors = pgTable("knowledge_connectors", {
  id: text("id").primaryKey(),
  origin: connectorOriginEnum("origin").notNull(),
  /** npm package name or `owner/repo`. */
  spec: text("spec"),
  version: text("version").notNull(),
  integrity: text("integrity"),
  manifest: jsonb("manifest").$type<ConnectorManifest>().notNull(),
  approvedByUserId: uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedByName: text("approved_by_name"),
  approvedAt: timestamptz("approved_at"),
  revokedAt: timestamptz("revoked_at"),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

export type KnowledgeConnectorRow = typeof knowledgeConnectors.$inferSelect;

/** A source of a project: a connector with its settings. Secrets are one encrypted JSON object (`SecretBox`). */
export const knowledgeSourceConfigs = pgTable(
  "knowledge_source_configs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    connectorId: text("connector_id").notNull(),
    name: text("name").notNull(),
    settings: jsonb("settings").$type<ConnectorSettingValues>().notNull().default({}),
    secretsEncrypted: text("secrets_encrypted").notNull().default(""),
    /** Names of the secret settings that have a value (the values never leave the server). */
    secretKeys: text("secret_keys").array().notNull().default(sql`'{}'::text[]`),
    hostId: uuid("host_id").references(() => hosts.id, { onDelete: "set null" }),
    schedule: jsonb("schedule").$type<ScheduleTrigger>(),
    timezone: text("timezone").notNull().default("Europe/Zurich"),
    nextSyncAt: timestamptz("next_sync_at"),
    enabled: boolean("enabled").notNull().default(true),
    networkMode: connectorNetworkModeEnum("network_mode").notNull().default("allowlist"),
    maxDocumentsPerSync: integer("max_documents_per_sync").notNull().default(200),
    maxExtractionJobsPerDay: integer("max_extraction_jobs_per_day").notNull().default(3),
    maxCharsPerDay: integer("max_chars_per_day").notNull().default(200000),
    counterDay: text("counter_day").notNull().default(""),
    extractionJobsToday: integer("extraction_jobs_today").notNull().default(0),
    charsToday: integer("chars_today").notNull().default(0),
    syncsTotal: integer("syncs_total").notNull().default(0),
    extractionJobsTotal: integer("extraction_jobs_total").notNull().default(0),
    extractionAgentId: uuid("extraction_agent_id").references(() => projectAgents.id, { onDelete: "set null" }),
    /** SHA-256 (hex) of the webhook token; `null` = webhook off. The token itself is shown once. */
    webhookTokenHash: text("webhook_token_hash"),
    webhookLastAt: timestamptz("webhook_last_at"),
    /** Where the last successful sync stopped (connector-specific, e.g. the newest change time). */
    cursor: text("cursor"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [index("knowledge_source_configs_project_idx").on(table.projectId), index("knowledge_source_configs_due_idx").on(table.nextSyncAt)],
);

export type KnowledgeSourceConfigRow = typeof knowledgeSourceConfigs.$inferSelect;

/** One run of a connector on a host (sync or connection test). */
export const knowledgeSyncRuns = pgTable(
  "knowledge_sync_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => knowledgeSourceConfigs.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    trigger: syncTriggerEnum("trigger").notNull(),
    mode: connectorRunModeEnum("mode").notNull().default("sync"),
    status: syncRunStatusEnum("status").notNull().default("queued"),
    hostId: uuid("host_id").references(() => hosts.id, { onDelete: "set null" }),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Cursor the run started from (stored so a retry or a late result stays consistent). */
    cursorBefore: text("cursor_before"),
    cursorAfter: text("cursor_after"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    dispatchedAt: timestamptz("dispatched_at"),
    startedAt: timestamptz("started_at"),
    finishedAt: timestamptz("finished_at"),
    seen: integer("seen").notNull().default(0),
    created: integer("created").notNull().default(0),
    changed: integer("changed").notNull().default(0),
    unchanged: integer("unchanged").notNull().default(0),
    removed: integer("removed").notNull().default(0),
    truncated: boolean("truncated").notNull().default(false),
    complete: boolean("complete").notNull().default(false),
    error: text("error"),
    sampleTitle: text("sample_title"),
    extractionJobId: uuid("extraction_job_id").references(() => jobs.id, { onDelete: "set null" }),
    extractionSkipped: text("extraction_skipped"),
  },
  (table) => [index("knowledge_sync_runs_source_idx").on(table.sourceId, table.createdAt), index("knowledge_sync_runs_status_idx").on(table.status)],
);

export type KnowledgeSyncRunRow = typeof knowledgeSyncRuns.$inferSelect;

/** A raw document of a source, keyed by source and external ID; `contentHash` lets unchanged documents be skipped. */
export const knowledgeDocuments = pgTable(
  "knowledge_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => knowledgeSourceConfigs.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    title: text("title").notNull(),
    url: text("url"),
    mime: text("mime").notNull().default("text/markdown"),
    sourceUpdatedAt: timestamptz("source_updated_at"),
    content: text("content").notNull().default(""),
    contentHash: text("content_hash").notNull(),
    metadata: jsonb("metadata").$type<ConnectorDocumentMetadata>().notNull(),
    chars: integer("chars").notNull().default(0),
    version: integer("version").notNull().default(1),
    /** When hello-orca last saw the content (or title) change. */
    changedAt: timestamptz("changed_at").notNull().defaultNow(),
    firstSeenAt: timestamptz("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
    lastSeenRunId: uuid("last_seen_run_id"),
    deletedAt: timestamptz("deleted_at"),
    /** The extraction job that received this version of the document and the hash it got. */
    extractionJobId: uuid("extraction_job_id").references(() => jobs.id, { onDelete: "set null" }),
    extractedHash: text("extracted_hash"),
    extractedAt: timestamptz("extracted_at"),
  },
  (table) => [
    uniqueIndex("knowledge_documents_source_external_unique").on(table.sourceId, table.externalId),
    index("knowledge_documents_project_changed_idx").on(table.projectId, table.changedAt),
    index("knowledge_documents_extraction_job_idx").on(table.extractionJobId),
  ],
);

export type KnowledgeDocumentRow = typeof knowledgeDocuments.$inferSelect;

/** Passages of a document for full-text search (`search` is a generated tsvector, config `simple`). */
export const knowledgeDocumentChunks = pgTable(
  "knowledge_document_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: "cascade" }),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => knowledgeSourceConfigs.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    text: text("text").notNull(),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('simple'::regconfig, coalesce(text, ''))`),
  },
  (table) => [uniqueIndex("knowledge_document_chunks_unique").on(table.documentId, table.idx), index("knowledge_document_chunks_search_idx").using("gin", table.search), index("knowledge_document_chunks_project_idx").on(table.projectId)],
);

export type KnowledgeDocumentChunkRow = typeof knowledgeDocumentChunks.$inferSelect;

// ---------------------------------------------------------------- Stage 4: access tokens, health, semantic search

export const accessTokenScopeEnum = pgEnum("access_token_scope", AccessTokenScope.enum);

/** Personal access tokens for the external MCP endpoint; like session and host tokens only the SHA-256 is stored. */
export const personalAccessTokens = pgTable(
  "personal_access_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** Last 4 characters of the token. */
    hint: text("hint").notNull(),
    scope: accessTokenScopeEnum("scope").notNull().default("read"),
    allProjects: boolean("all_projects").notNull().default(false),
    projectIds: uuid("project_ids").array().notNull().default(sql`'{}'::uuid[]`),
    expiresAt: timestamptz("expires_at"),
    revokedAt: timestamptz("revoked_at"),
    lastUsedAt: timestamptz("last_used_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("personal_access_tokens_hash_unique").on(table.tokenHash), index("personal_access_tokens_user_idx").on(table.userId)],
);

export type PersonalAccessTokenRow = typeof personalAccessTokens.$inferSelect;

/** One health value per day of a project's knowledge (`project_id`) or of a whole workspace (`project_id` null). */
export const knowledgeHealthSnapshots = pgTable(
  "knowledge_health_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    /** UTC day `YYYY-MM-DD`. */
    day: text("day").notNull(),
    score: integer("score"),
    counts: jsonb("counts").$type<KnowledgeHealthCounts>().notNull(),
  },
  (table) => [
    uniqueIndex("knowledge_health_project_day_unique").on(table.projectId, table.day).where(sql`${table.projectId} IS NOT NULL`),
    uniqueIndex("knowledge_health_workspace_day_unique").on(table.workspaceId, table.day).where(sql`${table.projectId} IS NULL`),
  ],
);

/** Semantic search of the instance (one row). The embeddings table itself is created at runtime if `vector` exists. */
export const knowledgeEmbeddingSettings = pgTable(
  "knowledge_embedding_settings",
  {
    id: boolean("id").primaryKey().default(true),
    providerId: uuid("provider_id").references(() => modelProviders.id, { onDelete: "set null" }),
    model: text("model").notNull().default(""),
    /** The provider's address when the admin chose it; if it changes later, nothing is sent until the admin confirms again. */
    baseUrl: text("base_url").notNull().default(""),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [check("knowledge_embedding_settings_single", sql`${table.id}`)],
);
