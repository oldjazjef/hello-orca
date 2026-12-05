import { boolean, check, index, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** Registrierungsmodus der Instanz (FR-SRV-14); `invite_only` ist der Standard. */
export const registrationModeEnum = pgEnum("registration_mode", ["invite_only", "open"]);
export const workspaceRoleEnum = pgEnum("workspace_role", ["owner", "admin", "member"]);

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
