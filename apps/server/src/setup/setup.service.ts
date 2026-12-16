import { createHash, timingSafeEqual } from "node:crypto";
import { ConflictException, ForbiddenException, Inject, Injectable, Logger, type OnApplicationBootstrap } from "@nestjs/common";
import type { SetupRequest, SetupStatus, UserProfile } from "@orca/protocol";
import { isNotNull, sql } from "drizzle-orm";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { PasswordService } from "../auth/password.service.js";
import { type IssuedSession, SessionService } from "../auth/session.service.js";
import { UserHandleService } from "../auth/user-handles.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { instanceSettings, users, workspaceMembers, workspaces } from "../db/schema.js";

/** Compares two strings in constant time and independent of length (via SHA-256 digests). */
function secretsMatch(expected: string, given: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(expected), digest(given));
}

/**
 * Warning for startup: in production without a setup code, the first visitor to a fresh instance can make themselves
 * admin. `undefined` if there is nothing to warn about.
 */
export function setupWarning(config: Pick<AppConfig, "nodeEnv" | "setupToken">, setupRequired: boolean): string | undefined {
  if (config.nodeEnv !== "production" || config.setupToken !== undefined || !setupRequired) {
    return undefined;
  }
  return "The initial setup is still open and ORCA_SETUP_TOKEN is not set: whoever opens the instance first can make themselves admin. Please set ORCA_SETUP_TOKEN (at least 16 characters) or complete the setup right away.";
}

/** Key of the advisory lock that serializes parallel setup calls. */
const SETUP_LOCK_KEY = 7_041_001;

export interface SetupResult {
  readonly user: UserProfile;
  readonly session: IssuedSession;
}

@Injectable()
export class SetupService implements OnApplicationBootstrap {
  private readonly logger = new Logger("Setup");

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly handles: UserHandleService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const warning = setupWarning(this.config, (await this.status()).setupRequired);
    if (warning !== undefined) {
      this.logger.warn(warning);
    }
  }

  async status(): Promise<SetupStatus> {
    const [completed] = await this.db
      .select({ id: instanceSettings.id })
      .from(instanceSettings)
      .where(isNotNull(instanceSettings.setupCompletedAt))
      .limit(1);
    return { setupRequired: completed === undefined, setupTokenRequired: this.config.setupToken !== undefined };
  }

  /**
   * Runs the initial setup exactly once. A transactional advisory lock serializes parallel calls;
   * whoever gets the lock second sees the completed setup and gets 409.
   */
  async complete(input: SetupRequest): Promise<SetupResult> {
    const { setupToken } = this.config;
    if (setupToken !== undefined && (input.setupToken === undefined || !secretsMatch(setupToken, input.setupToken))) {
      throw new ForbiddenException("The setup code is incorrect.");
    }
    const passwordHash = await this.passwords.hash(input.password); // expensive, therefore outside the transaction
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK_KEY})`);
      const [completed] = await tx
        .select({ id: instanceSettings.id })
        .from(instanceSettings)
        .where(isNotNull(instanceSettings.setupCompletedAt))
        .limit(1);
      if (completed !== undefined) {
        throw new ConflictException("The setup has already been completed.");
      }
      await tx.insert(instanceSettings).values({
        instanceName: input.instanceName,
        publicUrl: input.publicUrl,
        setupCompletedAt: new Date(),
        registrationMode: "invite_only",
      });
      const [user] = await tx
        .insert(users)
        .values({
          email: input.adminEmail,
          displayName: input.adminDisplayName,
          handle: await this.handles.allocate(tx, input.adminDisplayName),
          passwordHash,
          isInstanceAdmin: true,
        })
        .returning();
      const [workspace] = await tx.insert(workspaces).values({ name: input.workspaceName }).returning();
      if (user === undefined || workspace === undefined) {
        throw new Error("Setup failed: record not created.");
      }
      await tx.insert(workspaceMembers).values({ workspaceId: workspace.id, userId: user.id, role: "owner" });
      const session = await this.sessions.create(user.id, tx);
      return {
        user: { id: user.id, email: user.email, displayName: user.displayName, isInstanceAdmin: user.isInstanceAdmin },
        session,
      };
    });
  }
}
