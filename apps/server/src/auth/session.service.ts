import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { SessionClient } from "@orca/protocol";
import { and, eq, gt, lt, ne } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module.js";
import { sessions, users } from "../db/schema.js";
import { PUBSUB, type PubSub } from "../realtime/pubsub.js";
import type { AuthenticatedUser } from "./request-user.js";

export const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
/** `last_seen_at` and the expiry date are extended at most at this interval (saves writes). */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/** Database access that a transaction also offers. */
export type SessionWriter = Pick<Database, "insert">;

export interface IssuedSession {
  /** Plaintext token for the cookie; stored nowhere. */
  readonly token: string;
  readonly expiresAt: Date;
}

export interface AuthenticatedSession {
  readonly user: AuthenticatedUser;
  /** Set if the session was extended and the cookie should be renewed. */
  readonly renewedUntil: Date | undefined;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PUBSUB) private readonly pubsub: PubSub,
  ) {}

  /** Creates a session; `writer` allows doing that within a transaction. */
  async create(userId: string, writer: SessionWriter = this.db, client: SessionClient = "web"): Promise<IssuedSession> {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS);
    await writer.insert(sessions).values({ id: hashToken(token), userId, expiresAt, client });
    return { token, expiresAt };
  }

  /** Checks a token and extends the session on activity (sliding expiry). */
  async authenticate(token: string): Promise<AuthenticatedSession | undefined> {
    const id = hashToken(token);
    const now = new Date();
    const [row] = await this.db
      .select({
        sessionId: sessions.id,
        lastSeenAt: sessions.lastSeenAt,
        client: sessions.client,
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
        client: row.client,
      },
      renewedUntil,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, sessionId));
    // Open browser streams of this session end (on all replicas).
    await this.pubsub.publish({ type: "sessionRevoked", sessionId });
  }

  /** Ends all sessions of a user (FR-AUTH-03). */
  async revokeAll(userId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.userId, userId));
    await this.pubsub.publish({ type: "userSessionsRevoked", userId });
  }

  /** Ends all sessions of a user except the given one (password change). */
  async revokeOthers(userId: string, keepSessionId: string): Promise<void> {
    await this.db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId)));
    await this.pubsub.publish({ type: "userSessionsRevoked", userId, exceptSessionId: keepSessionId });
  }

  /** Cleans up expired sessions; called on every login. */
  async deleteExpired(): Promise<void> {
    await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  }
}
