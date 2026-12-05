import { Inject, Injectable } from "@nestjs/common";
import type { AuditAction, AuditEntry, AuditTarget } from "@orca/protocol";
import { desc, eq } from "drizzle-orm";
import { toIso } from "../common/time.js";
import { DATABASE, type Database, type Transaction } from "../db/database.module.js";
import { auditLog, users } from "../db/schema.js";

const LIST_LIMIT = 200;

export interface AuditRecord {
  readonly workspaceId: string;
  readonly actorUserId: string;
  readonly action: AuditAction;
  readonly target: AuditTarget;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Schreibt einen Eintrag in der Transaktion der protokollierten Änderung, damit beides zusammen gilt oder nicht. */
  async record(tx: Transaction, entry: AuditRecord): Promise<void> {
    await tx.insert(auditLog).values(entry);
  }

  /** Die neuesten Einträge eines Workspaces, neueste zuerst. */
  async list(workspaceId: string): Promise<readonly AuditEntry[]> {
    const rows = await this.db
      .select({
        id: auditLog.id,
        action: auditLog.action,
        target: auditLog.target,
        createdAt: auditLog.createdAt,
        actorId: users.id,
        actorName: users.displayName,
      })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorUserId))
      .where(eq(auditLog.workspaceId, workspaceId))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(LIST_LIMIT);
    return rows.map((row) => ({
      id: row.id,
      action: row.action,
      target: row.target,
      createdAt: toIso(row.createdAt),
      actor: row.actorId === null || row.actorName === null ? null : { id: row.actorId, displayName: row.actorName },
    }));
  }
}
