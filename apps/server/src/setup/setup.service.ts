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

/** Vergleicht zwei Strings in konstanter Zeit und unabhängig von der Länge (über SHA-256-Digests). */
function secretsMatch(expected: string, given: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();
  return timingSafeEqual(digest(expected), digest(given));
}

/**
 * Warnung für den Start: Im Produktionsbetrieb ohne Setup-Code kann sich der erste Besucher einer frischen Instanz zum
 * Admin machen. `undefined`, wenn nichts zu warnen ist.
 */
export function setupWarning(config: Pick<AppConfig, "nodeEnv" | "setupToken">, setupRequired: boolean): string | undefined {
  if (config.nodeEnv !== "production" || config.setupToken !== undefined || !setupRequired) {
    return undefined;
  }
  return "Die Ersteinrichtung ist noch offen und ORCA_SETUP_TOKEN ist nicht gesetzt: Wer die Instanz zuerst aufruft, kann sich zum Admin machen. Bitte ORCA_SETUP_TOKEN (mindestens 16 Zeichen) setzen oder die Einrichtung sofort abschliessen.";
}

/** Schlüssel des Advisory-Locks, der parallele Setup-Aufrufe serialisiert. */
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
   * Führt die Ersteinrichtung genau einmal aus. Ein transaktionaler Advisory-Lock serialisiert parallele Aufrufe;
   * wer den Lock als Zweiter erhält, sieht die abgeschlossene Einrichtung und bekommt 409.
   */
  async complete(input: SetupRequest): Promise<SetupResult> {
    const { setupToken } = this.config;
    if (setupToken !== undefined && (input.setupToken === undefined || !secretsMatch(setupToken, input.setupToken))) {
      throw new ForbiddenException("Der Setup-Code stimmt nicht.");
    }
    const passwordHash = await this.passwords.hash(input.password); // teuer, daher ausserhalb der Transaktion
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK_KEY})`);
      const [completed] = await tx
        .select({ id: instanceSettings.id })
        .from(instanceSettings)
        .where(isNotNull(instanceSettings.setupCompletedAt))
        .limit(1);
      if (completed !== undefined) {
        throw new ConflictException("Die Einrichtung wurde bereits abgeschlossen.");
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
        throw new Error("Einrichtung fehlgeschlagen: Datensatz nicht angelegt.");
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
