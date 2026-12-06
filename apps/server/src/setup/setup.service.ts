import { ConflictException, Inject, Injectable } from "@nestjs/common";
import type { SetupRequest, SetupStatus, UserProfile } from "@orca/protocol";
import { isNotNull, sql } from "drizzle-orm";
import { PasswordService } from "../auth/password.service.js";
import { type IssuedSession, SessionService } from "../auth/session.service.js";
import { UserHandleService } from "../auth/user-handles.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { instanceSettings, users, workspaceMembers, workspaces } from "../db/schema.js";

/** Schlüssel des Advisory-Locks, der parallele Setup-Aufrufe serialisiert. */
const SETUP_LOCK_KEY = 7_041_001;

export interface SetupResult {
  readonly user: UserProfile;
  readonly session: IssuedSession;
}

@Injectable()
export class SetupService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly handles: UserHandleService,
  ) {}

  async status(): Promise<SetupStatus> {
    const [completed] = await this.db
      .select({ id: instanceSettings.id })
      .from(instanceSettings)
      .where(isNotNull(instanceSettings.setupCompletedAt))
      .limit(1);
    return { setupRequired: completed === undefined };
  }

  /**
   * Führt die Ersteinrichtung genau einmal aus. Ein transaktionaler Advisory-Lock serialisiert parallele Aufrufe;
   * wer den Lock als Zweiter erhält, sieht die abgeschlossene Einrichtung und bekommt 409.
   */
  async complete(input: SetupRequest): Promise<SetupResult> {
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
