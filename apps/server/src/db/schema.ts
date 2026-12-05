import { boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { AuditAction, type AuditTarget, type HostCapability, type HostResources, HostStatus, RunnerPolicy, RunnerState } from "@orca/protocol";

/** Registrierungsmodus der Instanz (FR-SRV-14); `invite_only` ist der Standard. */
export const registrationModeEnum = pgEnum("registration_mode", ["invite_only", "open"]);
export const workspaceRoleEnum = pgEnum("workspace_role", ["owner", "admin", "member"]);
/** Rolle, die eine Einladung vergibt (kein Owner). */
export const invitationRoleEnum = pgEnum("invitation_role", ["member", "admin"]);

/** Werte kommen aus `AuditAction` in `@orca/protocol`, damit Protokoll und Datenbank nicht auseinanderlaufen. */
export const hostStatusEnum = pgEnum("host_status", HostStatus.enum);
export const runnerPolicyEnum = pgEnum("runner_policy", RunnerPolicy.enum);
export const runnerStateEnum = pgEnum("runner_state", RunnerState.enum);

export const auditActionEnum = pgEnum("audit_action", AuditAction.enum);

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
