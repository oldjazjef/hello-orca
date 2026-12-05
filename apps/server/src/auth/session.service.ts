import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, eq, gt, lt } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module.js";
import { sessions, users } from "../db/schema.js";
import type { AuthenticatedUser } from "./request-user.js";

export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
/** `last_seen_at` und Ablaufdatum werden höchstens in diesem Abstand verlängert (spart Schreibzugriffe). */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/** Datenbankzugriff, den auch eine Transaktion bietet. */
export type SessionWriter = Pick<Database, "insert">;

export interface IssuedSession {
  /** Klartext-Token für das Cookie; wird nirgends gespeichert. */
  readonly token: string;
  readonly expiresAt: Date;
}

export interface AuthenticatedSession {
  readonly user: AuthenticatedUser;
  /** Gesetzt, wenn die Session verlängert wurde und das Cookie erneuert werden soll. */
  readonly renewedUntil: Date | undefined;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class SessionService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Legt eine Session an; `writer` erlaubt, das innerhalb einer Transaktion zu tun. */
  async create(userId: string, writer: SessionWriter = this.db): Promise<IssuedSession> {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS);
    await writer.insert(sessions).values({ id: hashToken(token), userId, expiresAt });
    return { token, expiresAt };
  }

  /** Prüft ein Token und verlängert die Session bei Aktivität (gleitendes Ablaufdatum). */
  async authenticate(token: string): Promise<AuthenticatedSession | undefined> {
    const id = hashToken(token);
    const now = new Date();
    const [row] = await this.db
      .select({
        sessionId: sessions.id,
        lastSeenAt: sessions.lastSeenAt,
        userId: users.id,
        email: users.email,
        displayName: users.displayName,
        isInstanceAdmin: users.isInstanceAdmin,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, id), gt(sessions.expiresAt, now)))
      .limit(1);
    if (row === undefined) {
      return undefined;
    }
    let renewedUntil: Date | undefined;
    if (now.getTime() - row.lastSeenAt.getTime() > SESSION_TOUCH_INTERVAL_MS) {
      renewedUntil = new Date(now.getTime() + SESSION_LIFETIME_MS);
      await this.db.update(sessions).set({ lastSeenAt: now, expiresAt: renewedUntil }).where(eq(sessions.id, id));
    }
    return {
      user: {
        id: row.userId,
        email: row.email,
        displayName: row.displayName,
        isInstanceAdmin: row.isInstanceAdmin,
        sessionId: row.sessionId,
      },
      renewedUntil,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, sessionId));
  }

  /** Beendet alle Sessions eines Benutzers (FR-AUTH-03). */
  async revokeAll(userId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.userId, userId));
  }

  /** Räumt abgelaufene Sessions auf; wird bei jedem Login aufgerufen. */
  async deleteExpired(): Promise<void> {
    await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  }
}
