import { BadRequestException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import type { ChangePasswordRequest, LoginRequest, UserProfile } from "@orca/protocol";
import { eq } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module.js";
import { users } from "../db/schema.js";
import { LoginAttempts } from "./login-attempts.js";
import { PasswordService } from "./password.service.js";
import { type IssuedSession, SessionService } from "./session.service.js";

export interface LoginResult {
  readonly user: UserProfile;
  readonly session: IssuedSession;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly attempts: LoginAttempts,
  ) {}

  async login(credentials: LoginRequest): Promise<LoginResult> {
    this.attempts.assertAllowed(credentials.email);
    const [user] = await this.db.select().from(users).where(eq(users.email, credentials.email)).limit(1);
    if (user === undefined) {
      await this.passwords.verifyAgainstDummy(credentials.password);
      this.attempts.recordFailure(credentials.email);
      throw new UnauthorizedException("E-Mail oder Passwort ist falsch.");
    }
    if (!(await this.passwords.verify(user.passwordHash, credentials.password))) {
      this.attempts.recordFailure(credentials.email);
      throw new UnauthorizedException("E-Mail oder Passwort ist falsch.");
    }
    this.attempts.reset(credentials.email);
    await this.sessions.deleteExpired();
    const session = await this.sessions.create(user.id);
    return {
      user: { id: user.id, email: user.email, displayName: user.displayName, isInstanceAdmin: user.isInstanceAdmin },
      session,
    };
  }

  /**
   * Ändert das Passwort des angemeldeten Benutzers. Das aktuelle Passwort muss stimmen (Fehlversuche zählen für die
   * Kontosperre wie bei der Anmeldung); alle anderen Sessions des Benutzers enden, die aktuelle bleibt.
   */
  async changePassword(userId: string, currentSessionId: string, request: ChangePasswordRequest): Promise<void> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (user === undefined) {
      throw new UnauthorizedException("Nicht angemeldet.");
    }
    this.attempts.assertAllowed(user.email);
    if (!(await this.passwords.verify(user.passwordHash, request.currentPassword))) {
      this.attempts.recordFailure(user.email);
      throw new BadRequestException("Das aktuelle Passwort ist falsch.");
    }
    this.attempts.reset(user.email);
    await this.db.update(users).set({ passwordHash: await this.passwords.hash(request.newPassword) }).where(eq(users.id, userId));
    await this.sessions.revokeOthers(userId, currentSessionId);
  }
}
