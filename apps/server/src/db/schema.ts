import { type AnyPgColumn, bigint, boolean, doublePrecision, check, customType, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { AgentOutcome, type BoardAction, type BoardElementData, type BoardElementKind, type FileAuthor, AgentToolName, AuditAction, type AuditTarget, ChangeSetStatus, ChatMessageKind, ChecksState, DEFAULT_JOB_LIMITS, HANDLE_PATTERN, type AgentLoginStatus, type HostCapability, type HostResources, HostStatus, LoginFlowState, LoginProvider, type ImageMimeType, JobOutputChunk, JobStatus, MergeMethod, type Mention, PermissionMode, type QuestionOption, PlanStatus, PullRequestState, RunnerPolicy, RunnerState } from "@orca/protocol";

/** Registrierungsmodus der Instanz (FR-SRV-14); `invite_only` ist der Standard. */
export const registrationModeEnum = pgEnum("registration_mode", ["invite_only", "open"]);
export const workspaceRoleEnum = pgEnum("workspace_role", ["owner", "admin", "member"]);
/** Rolle, die eine Einladung vergibt (kein Owner). */
export const invitationRoleEnum = pgEnum("invitation_role", ["member", "admin"]);

/** Werte kommen aus `AuditAction` in `@orca/protocol`, damit Protokoll und Datenbank nicht auseinanderlaufen. */
export const hostStatusEnum = pgEnum("host_status", HostStatus.enum);
export const runnerPolicyEnum = pgEnum("runner_policy", RunnerPolicy.enum);
export const runnerStateEnum = pgEnum("runner_state", RunnerState.enum);

export const jobStatusEnum = pgEnum("job_status", JobStatus.enum);
export const chatMessageKindEnum = pgEnum("chat_message_kind", ChatMessageKind.enum);

export const auditActionEnum = pgEnum("audit_action", AuditAction.enum);
export const agentToolEnum = pgEnum("agent_tool", AgentToolName.enum);
/** Berechtigungsmodus eines Agents (FR-TEAM-02); Werte aus `PermissionMode` in `@orca/protocol`. */
export const permissionModeEnum = pgEnum("permission_mode", PermissionMode.enum);
/** Zustand eines Change Sets (FR-MERGE-03/04); Werte aus `ChangeSetStatus`. */
export const changeSetStatusEnum = pgEnum("change_set_status", ChangeSetStatus.enum);
/** Zustand eines Pull Requests je Repository (FR-CHAT-06); Werte aus `PullRequestState`. */
export const checksStateEnum = pgEnum("checks_state", ChecksState.enum);
export const pullRequestStateEnum = pgEnum("pull_request_state", PullRequestState.enum);
/** Merge-Methode eines Projekts (FR-MERGE-03); Werte aus `MergeMethod`. */
export const mergeMethodEnum = pgEnum("merge_method", MergeMethod.enum);
/** Zustand eines Koordinator-Plans (FR-KOOR-03); Werte aus `PlanStatus`. */
export const planStatusEnum = pgEnum("plan_status", PlanStatus.enum);

/** Binärdaten (Postgres `bytea`) als Node-Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const instanceSettings = pgTable("instance_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  instanceName: text("instance_name").notNull(),
  publicUrl: text("public_url"),
  /** Gesetzt, sobald der Setup-Assistent abgeschlossen ist. */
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
    /** Immer kleingeschrieben gespeichert. */
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    /** Handle für @mentions: aus dem Anzeigenamen abgeleitet, pro Instanz eindeutig. */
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
    // Schützt davor, dass ein Konto mit anderer Gross-/Kleinschreibung angelegt wird.
    check("users_email_lowercase", sql`${table.email} = lower(${table.email})`),
  ],
);

export type User = typeof users.$inferSelect;

export const sessions = pgTable(
  "sessions",
  {
    /** SHA-256 (hex) des Tokens im Cookie; das Token selbst wird nie gespeichert. */
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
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
    /** SHA-256 (hex) des Tokens im Link; das Token selbst wird nie gespeichert. */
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
    /** Zähler für die fortlaufende Job-Nummer pro Projekt (`#142`). */
    jobCounter: integer("job_counter").notNull().default(0),
    /** Merge-Reihenfolge der Repository-Aliasse (FR-MERGE-04); nicht genannte folgen alphabetisch. */
    mergeOrder: jsonb("merge_order").$type<string[]>().notNull().default([]),
    /** Merge-Methode der Change Sets (Standard `squash`). */
    mergeMethod: mergeMethodEnum("merge_method").notNull().default("squash"),
    /** Mitglieder dürfen Change Sets ihrer eigenen Jobs freigeben und mergen (Standard: nein, FR-MERGE-03). */
    membersMayMerge: boolean("members_may_merge").notNull().default(false),
    /** Freigabe von Koordinator-Plänen durch einen Menschen (FR-KOOR-03); Standard: erforderlich. */
    planApprovalRequired: boolean("plan_approval_required").notNull().default(true),
    /** Wie viele Jobs des Projekts pro Runner gleichzeitig laufen dürfen (1 bis 8); die Instanz-Obergrenze begrenzt zusätzlich. */
    maxParallelJobs: integer("max_parallel_jobs").notNull().default(3),
    /** hello-orca mergt fertige Change Sets selbst, sobald sie mergebar und die Checks grün sind (Standard: aus). */
    autoMerge: boolean("auto_merge").notNull().default(false),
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
    /** https- oder ssh-Git-URL ohne Zugangsdaten; es werden keine Geheimnisse gespeichert. */
    url: text("url").notNull(),
    defaultBranch: text("default_branch").notNull().default("main"),
    /** Wird im Runner als Ordnername verwendet, daher streng eingeschränkt. */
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
 * Maschinen der Benutzer mit `orca-host` (FR-HOST-01..06). Die Datenbank ist die Quelle der Wahrheit für den Status;
 * die offenen WebSockets im Arbeitsspeicher sind nur Transportobjekte (FR-SRV-04b).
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
    /** SHA-256 (hex) des Host-Tokens; das Token selbst wird nie gespeichert. */
    tokenHash: text("token_hash").notNull(),
    status: hostStatusEnum("status").notNull().default("offline"),
    capabilities: jsonb("capabilities").$type<HostCapability[]>().notNull().default([]),
    resources: jsonb("resources").$type<HostResources>(),
    version: text("version"),
    maxRunners: integer("max_runners").notNull().default(2),
    lastSeenAt: timestamptz("last_seen_at"),
    /** Anmeldestatus der CLIs, wie der Host ihn meldet (nie Zugangsdaten); `null`, solange der Host keinen gemeldet hat. */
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
 * Anmeldeabläufe der CLIs, die der Besitzer eines Hosts aus dem Web-UI startet. Hier stehen nur Link und Gerätecode des
 * Anbieters (beides kurzlebig und ohne Zugang); Zugangsdaten und der Bestätigungscode von Claude kommen nie hierher.
 * Beendete Abläufe werden nach einer Stunde gelöscht.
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

/** Einmalige Tokens, mit denen `orca-host join` einen Host anlegt (FR-HOST-01/02). */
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
    /** SHA-256 (hex) des Tokens im Join-Link. */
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
 * Erreichtes Nutzungslimit einer CLI (Capability) auf einem Host: Bis `resetsAt` startet der Scheduler dort keine Jobs
 * dieser Capability. Der Zeitwächter löscht abgelaufene Zeilen und plant die betroffenen Projekte neu ein.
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

/** Ein Runner ist ein Docker-Container pro Projekt auf einem Host (FR-RUN-01/02). */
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
    /** Fehlermeldung des Hosts bei `failed`. */
    error: text("error"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    stoppedAt: timestamptz("stopped_at"),
    lastHeartbeatAt: timestamptz("last_heartbeat_at"),
  },
  (table) => [index("runners_project_id_idx").on(table.projectId), index("runners_host_id_idx").on(table.hostId)],
);

export type Runner = typeof runners.$inferSelect;

const HANDLE_SQL = sql.raw(`'${HANDLE_PATTERN.source}'`);

/** Workspace-weite Team-Vorlage (FR-TEAM-01). */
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
    /** Frei definierbare Capability (FR-HOST-03b), z. B. `claude`. */
    capability: text("capability").notNull(),
    /** Erlaubte Repository-Aliasse; leer = alle. */
    repositoryAliases: jsonb("repository_aliases").$type<string[]>().notNull().default([]),
    /** Berechtigungsmodus (Standard `edit`) und freigegebene Befehle für `edit_and_run` (Schritt 7a). */
    permissionMode: permissionModeEnum("permission_mode").notNull().default("edit"),
    allowedCommands: jsonb("allowed_commands").$type<string[]>().notNull().default([]),
    /** Modell der CLI (z. B. `sonnet`); `null` = Standard der CLI. */
    model: text("model"),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    uniqueIndex("team_template_agents_template_handle_unique").on(table.templateId, table.handle),
    check("team_template_agents_handle_format", sql`${table.handle} ~ ${HANDLE_SQL}`),
  ],
);

export type TeamTemplateAgentRow = typeof teamTemplateAgents.$inferSelect;

/** Team eines Projekts, als Kopie einer Vorlage oder direkt angelegt (FR-TEAM-03). */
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
    /** Berechtigungsmodus (Standard `edit`) und freigegebene Befehle für `edit_and_run` (Schritt 7a). */
    permissionMode: permissionModeEnum("permission_mode").notNull().default("edit"),
    allowedCommands: jsonb("allowed_commands").$type<string[]>().notNull().default([]),
    /** Modell der CLI (z. B. `sonnet`); `null` = Standard der CLI. */
    model: text("model"),
    position: integer("position").notNull().default(0),
    /** Der Koordinator des Projekts (FR-KOOR-01): genau einer je Projekt, nicht löschbar, Rechte fest. */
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
 * Eigene Chats eines Projekts neben dem Hauptchat. Ein Fork übernimmt den Verlauf seines Ursprungs bis zur Nachricht
 * `forkedFromSeq` (nur gelesen, nicht kopiert); `forkedFromChatId` `null` heisst: vom Hauptchat geforkt.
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
    /** Die letzte übernommene Nachricht (zur Anzeige) und ihre `seq`; beide `null` bei einem neuen, leeren Chat. */
    forkedFromMessageId: uuid("forked_from_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    forkedFromSeq: bigint("forked_from_seq", { mode: "number" }),
    /** Der Titel ist noch der vorgegebene; die erste eigene Nachricht eines Menschen gibt dem Chat dann ihren Titel. */
    autoTitle: boolean("auto_title").notNull().default(true),
    archivedAt: timestamptz("archived_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    lastMessageAt: timestamptz("last_message_at").notNull().defaultNow(),
  },
  (table) => [index("project_chats_project_idx").on(table.projectId)],
);

export type ProjectChatRow = typeof projectChats.$inferSelect;

/** Nachrichten des Projekt-Chats (FR-CHAT-01..04). */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Fortlaufende Reihenfolge; dient als stabiler Cursor für die Paginierung. */
    seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** `null` = Hauptkanal; sonst die Wurzelnachricht des Job-Threads. */
    threadId: uuid("thread_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    /** Eigener Chat, zu dem die Nachricht gehört; `null` = Hauptchat. Antworten in Threads tragen den Chat ihrer Wurzel. */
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

/** Bilder an Nachrichten (`post_image`); die Bytes liegen in der Datenbank, die Auslieferung prüft das Projekt. */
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

/** Auftrag an einen Agent (FR-JOB-01..04). Jeder Job hat seinen Thread; die auslösende Nachricht ist die Wurzel. */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Fortlaufende Nummer pro Projekt. */
    number: integer("number").notNull(),
    agentId: uuid("agent_id").references(() => projectAgents.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => projectTeams.id, { onDelete: "set null" }),
    /** Namen zum Zeitpunkt der Erstellung, damit der Job nach dem Löschen des Agents lesbar bleibt. */
    agentHandle: text("agent_handle").notNull(),
    agentName: text("agent_name").notNull(),
    teamName: text("team_name").notNull(),
    /** Benötigte Capability des Agents zum Zeitpunkt der Erstellung (FR-JOB-03). */
    capability: text("capability").notNull(),
    /** Berechtigungen des Agents zum Zeitpunkt der Erstellung (Schritt 7a); spätere Änderungen wirken nicht auf den Job. */
    permissionMode: permissionModeEnum("permission_mode").notNull().default("edit"),
    allowedCommands: jsonb("allowed_commands").$type<string[]>().notNull().default([]),
    /** Modell des Agents zum Zeitpunkt der Erstellung; `null` = Standard der CLI. */
    model: text("model"),
    /** Prompt-Teile zum Zeitpunkt der Erstellung; spätere Änderungen am Team wirken nicht auf bestehende Jobs. */
    teamPrompt: text("team_prompt").notNull().default(""),
    agentPrompt: text("agent_prompt").notNull().default(""),
    instruction: text("instruction").notNull(),
    repositoryAliases: jsonb("repository_aliases").$type<string[]>().notNull().default([]),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    priority: integer("priority").notNull().default(0),
    status: jobStatusEnum("status").notNull().default("queued"),
    runnerId: uuid("runner_id").references(() => runners.id, { onDelete: "set null" }),
    queueReason: text("queue_reason"),
    /** Der Job wartet, weil die CLI auf diesem Host abgemeldet ist; gesetzt beim Zurückstellen, gelöscht bei der nächsten Zuweisung. */
    waitingForLogin: jsonb("waiting_for_login").$type<{ hostId: string; hostName: string; provider: LoginProvider }>(),
    /** Der Job wartet auf Nutzungsvolumen bis zu diesem Zeitpunkt; `null`, wenn er nicht wegen eines Nutzungslimits wartet. */
    usageLimitUntil: timestamptz("usage_limit_until"),
    /** Woran der Job gerade arbeitet («Liest README.md»), aus der Live-Ausgabe; `null` vor dem ersten Ausgabeblock. */
    activity: text("activity"),
    error: text("error"),
    threadRootMessageId: uuid("thread_root_message_id")
      .notNull()
      .references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    /** Chat, aus dem der Job kommt (`null` = Hauptchat); Meldungen zum Job landen dort. */
    chatId: uuid("chat_id").references((): AnyPgColumn => projectChats.id, { onDelete: "set null" }),
    branch: text("branch").notNull(),
    /** Geschlossen vom Koordinator (`close_job`/`close_plan`): erledigt, ersetzt oder nicht mehr nötig. */
    closedAt: timestamptz("closed_at"),
    closeReason: text("close_reason"),
    /** Ablauf im Reiter «Jobs» archiviert (nur Darstellung, wirkt nicht auf den Job). */
    flowArchivedAt: timestamptz("flow_archived_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    startedAt: timestamptz("started_at"),
    finishedAt: timestamptz("finished_at"),
    /** Zeitpunkt der letzten Zuweisung an einen Runner; Grundlage des Zeitlimits (FR-JOB-09). */
    assignedAt: timestamptz("assigned_at"),
    /** Zeit- und Rundenlimit zum Zeitpunkt der Erstellung (FR-JOB-09). */
    timeoutMs: integer("timeout_ms").notNull().default(DEFAULT_JOB_LIMITS.timeoutMs),
    maxTurns: integer("max_turns").notNull().default(DEFAULT_JOB_LIMITS.maxTurns),
    /** Abschlussbericht der CLI (gekürzt), sofern der Host einen gemeldet hat. */
    summary: text("summary"),
    /**
     * Versuch des Jobs (ab 1). Ein erneuter Versuch behält die Nummer des Jobs und zählt hier hoch, damit «#19» über alle
     * Versuche eindeutig bleibt; jeder Versuch ist eine eigene Zeile mit eigenem Thread.
     */
    attempt: integer("attempt").notNull().default(1),
    /** Bei einem erneuten Versuch (FR-JOB-10) der vorherige Versuch. */
    retryOfJobId: uuid("retry_of_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** Konfliktjob (FR-MERGE-05): der Host checkt den bestehenden Remote-Branch aus statt ihn neu anzulegen. */
    existingBranch: boolean("existing_branch").notNull().default(false),
    /** Koordinator-Job (FR-KOOR-02): er liefert einen Plan statt Code, s. `propose_plan`. */
    coordinator: boolean("coordinator").notNull().default(false),
    /** Der Job, der diesen Auftrag per `request_job` gestellt hat (FR-MCP-04); `null` bei Aufträgen von Menschen. */
    requestedByJobId: uuid("requested_by_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** Tiefe der Kette von `request_job`-Aufträgen (0 = von einem Menschen); höchstens 3 (FR-MCP-04). */
    requestDepth: integer("request_depth").notNull().default(0),
    /** Fehleranalyse des Koordinators: der fehlgeschlagene Job, um den sich dieser Koordinator-Lauf kümmert. */
    recoversJobId: uuid("recovers_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /**
     * Freigabe durch den Koordinator: der Job, dessen Change Set dieser Koordinator-Lauf beurteilt (mergen oder einen
     * Menschen fragen).
     */
    reviewsJobId: uuid("reviews_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** Sitzung der CLI (Claude), mit der ein neuer Versuch oder Folgeauftrag fortsetzen kann; vom Host gemeldet. */
    sessionId: text("session_id"),
    /** Der Job, an dessen Sitzung dieser Job anknüpft (Folgeauftrag oder neuer Versuch); Plugin «Sitzung fortsetzen». */
    continuesJobId: uuid("continues_job_id").references((): AnyPgColumn => jobs.id, { onDelete: "set null" }),
    /** Kosten und Tokens des Laufs (Plugin «Kosten und Tokens»); `null`, solange die CLI nichts gemeldet hat. */
    costUsd: doublePrecision("cost_usd"),
    inputTokens: bigint("input_tokens", { mode: "number" }),
    outputTokens: bigint("output_tokens", { mode: "number" }),
    cacheTokens: bigint("cache_tokens", { mode: "number" }),
  },
  (table) => [
    uniqueIndex("jobs_project_number_attempt_unique").on(table.projectId, table.number, table.attempt),
    uniqueIndex("jobs_thread_root_unique").on(table.threadRootMessageId),
    index("jobs_project_status_idx").on(table.projectId, table.status),
    index("jobs_runner_id_idx").on(table.runnerId),
    index("jobs_recovers_job_idx").on(table.recoversJobId),
    index("jobs_reviews_job_idx").on(table.reviewsJobId),
  ],
);

export type JobRow = typeof jobs.$inferSelect;

/** Live-Ausgabe eines Jobs in Blöcken (FR-JOB-06). `seq` ist je Job eindeutig; Duplikate nach einem Reconnect entfallen (FR-SRV-09). */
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

/** Ergebnis je Repository eines Jobs: der Change Set (FR-MERGE-01/02, FR-AUD-01). */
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
    /** Nummer des Pull Requests (aus der URL); `null` ohne PR. */
    prNumber: integer("pr_number"),
    /** Zustand des PRs; `null` ohne PR (FR-CHAT-06). */
    prState: pullRequestStateEnum("pr_state"),
    /** GitHub-Mergeability; `null`, solange unbekannt. */
    mergeable: boolean("mergeable"),
    /** Zusammenfassung der Checks des PRs; `null`, solange der Host sie nicht gemeldet hat (älterer Host oder noch keine Abfrage). */
    checks: checksStateEnum("checks"),
    mergeCommitSha: text("merge_commit_sha"),
    mergeError: text("merge_error"),
    /** Position in der Merge-Reihenfolge; gesetzt bei der Freigabe (FR-MERGE-04). */
    mergeOrder: integer("merge_order"),
  },
  (table) => [uniqueIndex("job_repositories_job_alias_unique").on(table.jobId, table.alias)],
);

export type JobRepositoryRow = typeof jobRepositories.$inferSelect;

/**
 * Change Set eines Jobs (FR-MERGE-02/03): die PRs der Repositories eines Jobs als Einheit, die gemeinsam freigegeben und
 * gemergt werden (FR-MERGE-04: ganz oder gar nicht, Fehler als `partially_merged` mit Details).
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
    /** Grund oder Hinweis zum letzten Merge-Lauf (deutsch). */
    error: text("error"),
    /** Letzter Grund, warum der Auto-Merge nicht greift und im Hauptchat gemeldet wurde; verhindert Wiederholungen. */
    autoMergeNotice: text("auto_merge_notice"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("change_sets_job_unique").on(table.jobId)],
);

export type ChangeSetRow = typeof changeSets.$inferSelect;

/**
 * Werkzeugaufrufe eines Jobs aus dem Runner (FR-MCP-02/03/05). Der Schlüssel (Job, Anfrage) dedupliziert Wiederholungen
 * nach einem Reconnect (der Host sendet unbeantwortete Anfragen erneut). `outcome` ist `null`, solange die Anfrage offen
 * ist (z. B. eine Frage ohne Antwort); danach wird dieselbe Antwort erneut ausgeliefert.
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
 * Fragen eines Agents an einen Menschen (FR-MCP-03). Eine Frage ist offen, solange weder `answered_at` noch `closed_at`
 * gesetzt ist. Die Frage selbst steht als Agent-Nachricht im Thread (`message_id`); je Job ist höchstens eine offen.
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
    /** Die Antwort-Nachricht des Menschen im Thread. */
    answeredMessageId: uuid("answered_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    answeredAt: timestamptz("answered_at"),
    /** Gesetzt, wenn der Job vor einer Antwort endet oder abgebrochen wird. */
    closedAt: timestamptz("closed_at"),
    /** Vorgegebene Antworten (2 bis 4); leer bei einer Frage ohne Optionen. */
    options: jsonb("options").$type<QuestionOption[]>().notNull().default([]),
    /** Index der empfohlenen Option. */
    recommended: integer("recommended"),
    /** Kopie der Frage im Hauptchat; dort kann sie ebenfalls beantwortet werden. */
    mainMessageId: uuid("main_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    /** Index der gewählten Option; `null` bei einer freien Antwort. */
    answerChoice: integer("answer_choice"),
    /** Freier Text der Antwort, wie Menschen ihn geschrieben haben. */
    answerText: text("answer_text"),
    /** Anzeigename des antwortenden Menschen zum Zeitpunkt der Antwort. */
    answeredByName: text("answered_by_name"),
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
 * Abhängigkeiten zwischen Jobs (FR-JOB-12): der Job `job_id` startet erst, wenn `depends_on_job_id` erfolgreich war.
 * Zyklen verhindert die Anlage (Pläne und `request_job` erzeugen nur Vorwärtskanten).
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

/** Ein Koordinator-Plan (FR-KOOR-03): Vorschlag im Thread des Koordinator-Jobs, Freigabe, Ausführung und Ergebnis. */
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
    /** Die Nachricht, die den Plan im Thread zeigt. */
    messageId: uuid("message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    /** Der Hinweis auf den Plan im Hauptkanal; dort zeigt der Chat dieselbe Plan-Karte mit Freigabe. */
    pointerMessageId: uuid("pointer_message_id").references((): AnyPgColumn => chatMessages.id, { onDelete: "set null" }),
    status: planStatusEnum("status").notNull().default("proposed"),
    summary: text("summary").notNull(),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamptz("approved_at"),
    /** Geschlossen vom Koordinator (`close_plan`), weil die Arbeit anders erledigt oder überholt ist. */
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

/** Teilaufgabe eines Plans; `job_id` ist gesetzt, sobald der Plan freigegeben und der Job angelegt ist. */
export const planTasks = pgTable(
  "plan_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    /** Handle des Teams bzw. Agents, wie vorgeschlagen (wird bei der Freigabe aufgelöst). */
    target: text("target").notNull(),
    instruction: text("instruction").notNull(),
    repositoryAliases: jsonb("repository_aliases").$type<string[]>().notNull().default([]),
    /** Schlüssel der Vorgänger-Teilaufgaben. */
    dependsOn: jsonb("depends_on").$type<string[]>().notNull().default([]),
    position: integer("position").notNull().default(0),
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
  },
  (table) => [uniqueIndex("plan_tasks_plan_key_unique").on(table.planId, table.key), index("plan_tasks_job_idx").on(table.jobId)],
);

export type PlanTaskRow = typeof planTasks.$inferSelect;

/**
 * Ablage eines Projekts: gemeinsame Dateien der Runner und Menschen. Die Bytes liegen auf dem Datenträger des Servers
 * (`<ORCA_DATA_DIR>/files/<project_id>/<storage_key>`); ein Überschreiben legt einen neuen `storage_key` an und entfernt
 * den alten erst nach dem Commit. Je Projekt ist ein Pfad eindeutig.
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
    /** Zuletzt geschrieben von einem Menschen … */
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** … oder von einem Agent in einem Job (Nummer bleibt, auch wenn der Job gelöscht wird). */
    updatedByJobId: uuid("updated_by_job_id").references(() => jobs.id, { onDelete: "set null" }),
    updatedByJobNumber: integer("updated_by_job_number"),
    /** Anzeigename zum Zeitpunkt des Schreibens (Mensch oder Agent). */
    updatedByName: text("updated_by_name").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("project_files_project_path_unique").on(table.projectId, table.path)],
);

export type ProjectFileRow = typeof projectFiles.$inferSelect;

/**
 * Dateien, die ein Mensch an eine Nachricht gehängt hat. Die Bytes liegen in der Ablage (`project_files`); Pfad, Name,
 * Typ und Grösse sind beim Senden festgehalten, damit die Nachricht lesbar bleibt, wenn die Datei gelöscht wird.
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

/** Elemente des Boards eines Projekts (Kreativboard). Inhalt als JSON (`BoardElementData`), Urheber als `FileAuthor`. */
export const boardElements = pgTable(
  "board_elements",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").$type<BoardElementKind>().notNull(),
    data: jsonb("data").$type<BoardElementData>().notNull(),
    z: integer("z").notNull(),
    createdBy: jsonb("created_by").$type<FileAuthor>().notNull(),
    updatedBy: jsonb("updated_by").$type<FileAuthor>().notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [index("board_elements_project_idx").on(table.projectId, table.z)],
);

export type BoardElementRow = typeof boardElements.$inferSelect;

/** Verlauf des Boards: eine Zeile je Operation; `seq` ist je Projekt fortlaufend und dient als Version. */
export const boardEvents = pgTable(
  "board_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    action: text("action").$type<BoardAction>().notNull(),
    elementId: uuid("element_id").notNull(),
    kind: text("kind").$type<BoardElementKind>().notNull(),
    actor: jsonb("actor").$type<FileAuthor>().notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [uniqueIndex("board_events_project_seq_unique").on(table.projectId, table.seq)],
);

export type BoardEventRow = typeof boardEvents.$inferSelect;

/** Zustand eines Harness-Plugins je Projekt (Plugin-System); ohne Zeile gelten die Vorgaben des Katalogs. */
export const projectHarnessPlugins = pgTable(
  "project_harness_plugins",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    pluginId: text("plugin_id").notNull(),
    enabled: boolean("enabled").notNull(),
    /** Konfiguration, vom Schema des Plugins geprüft (siehe `HARNESS_CONFIG_SCHEMAS`); Geheimnisse stehen hier im Klartext und verlassen den Server nie über die API. */
    config: jsonb("config").$type<unknown>().notNull().default({}),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [primaryKey({ name: "project_harness_plugins_pk", columns: [table.projectId, table.pluginId] })],
);

export type ProjectHarnessPluginRow = typeof projectHarnessPlugins.$inferSelect;

/** Wann ein geplanter Job (Plugin «Geplante Jobs») zuletzt gestartet wurde; `lastSlot` verhindert doppelte Starts. */
export const harnessScheduleState = pgTable(
  "harness_schedule_state",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    entryId: text("entry_id").notNull(),
    lastSlot: text("last_slot").notNull(),
    lastRunAt: timestamptz("last_run_at").notNull().defaultNow(),
  },
  (table) => [primaryKey({ name: "harness_schedule_state_pk", columns: [table.projectId, table.entryId] })],
);
