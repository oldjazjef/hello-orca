import postgres from "postgres";

/** PostgreSQL-Fehlercode für verletzte Unique-Constraints. */
const UNIQUE_VIOLATION = "23505";

/** `true`, wenn der Fehler (oder seine Ursache, Drizzle verpackt Treiberfehler) ein Unique-Verstoss ist. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    if (current instanceof postgres.PostgresError && current.code === UNIQUE_VIOLATION) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
