import postgres from "postgres";

/** PostgreSQL error code for violated unique constraints. */
const UNIQUE_VIOLATION = "23505";

/** `true` if the error (or its cause, Drizzle wraps driver errors) is a unique violation. */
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
