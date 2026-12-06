import { Injectable } from "@nestjs/common";
import { like, sql } from "drizzle-orm";
import type { Transaction } from "../db/database.module.js";
import { users } from "../db/schema.js";
import { handleCandidate, slugifyHandle } from "../common/handles.js";

/** Schlüssel des Advisory-Locks, der die Vergabe von Handles instanzweit serialisiert. */
const HANDLE_LOCK_KEY = 7_041_002;

/**
 * Vergibt die Handles für @mentions von Benutzern. Der Handle wird einmal aus dem Anzeigenamen abgeleitet
 * (`Ada Müller` → `ada-muller`) und ist pro Instanz eindeutig; bei Doppelten kommt ein Zähler dazu (`ada-2`).
 * Ein transaktionaler Advisory-Lock serialisiert parallele Kontoanlagen; der Unique-Index bleibt als letzte Absicherung.
 */
@Injectable()
export class UserHandleService {
  async allocate(tx: Transaction, displayName: string): Promise<string> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${HANDLE_LOCK_KEY})`);
    const base = slugifyHandle(displayName, 4);
    const taken = new Set((await tx.select({ handle: users.handle }).from(users).where(like(users.handle, `${base}%`))).map((row) => row.handle));
    for (let attempt = 1; ; attempt += 1) {
      const candidate = handleCandidate(base, attempt);
      if (!taken.has(candidate)) {
        return candidate;
      }
    }
  }
}
