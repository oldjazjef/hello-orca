import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import type { LoginRequest, UserProfile } from "@orca/protocol";
import { eq } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module.js";
import { users } from "../db/schema.js";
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
  ) {}

  async login(credentials: LoginRequest): Promise<LoginResult> {
    const [user] = await this.db.select().from(users).where(eq(users.email, credentials.email)).limit(1);
    if (user === undefined) {
      await this.passwords.verifyAgainstDummy(credentials.password);
      throw new UnauthorizedException("E-Mail oder Passwort ist falsch.");
    }
    if (!(await this.passwords.verify(user.passwordHash, credentials.password))) {
      throw new UnauthorizedException("E-Mail oder Passwort ist falsch.");
    }
    await this.sessions.deleteExpired();
    const session = await this.sessions.create(user.id);
    return {
      user: { id: user.id, email: user.email, displayName: user.displayName, isInstanceAdmin: user.isInstanceAdmin },
      session,
    };
  }
}
