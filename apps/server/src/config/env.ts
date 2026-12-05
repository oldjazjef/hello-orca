import { z } from "zod";

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    ORCA_PUBLIC_URL: z.string().min(1).default("localhost"),
    ORCA_TLS_MODE: z.enum(["auto", "internal", "off"]).default("auto"),
    ORCA_ADMIN_EMAIL: z.email().optional(),
  })
  .transform((env) => ({
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    publicUrl: env.ORCA_PUBLIC_URL,
    tlsMode: env.ORCA_TLS_MODE,
    adminEmail: env.ORCA_ADMIN_EMAIL,
  }));

/** Validierte, unveränderliche Konfiguration der Instanz. */
export type AppConfig = Readonly<z.infer<typeof envSchema>>;

export class ConfigError extends Error {
  constructor(public readonly issues: readonly string[]) {
    super(`Ungültige Konfiguration:\n${issues.map((i) => `  - ${i}`).join("\n")}`);
    this.name = "ConfigError";
  }
}

/** Leere Variablen (z. B. `ORCA_ADMIN_EMAIL=` in der .env) gelten als nicht gesetzt. */
function withoutEmptyValues(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && value.trim() !== "") {
      result[key] = value;
    }
  }
  return result;
}

/** Parst die Umgebungsvariablen einmalig und wirft einen lesbaren `ConfigError`. */
export function parseConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const parsed = envSchema.safeParse(withoutEmptyValues(env));
  if (parsed.success) {
    return Object.freeze(parsed.data);
  }
  throw new ConfigError(
    parsed.error.issues.map((issue) => {
      const name = issue.path.length > 0 ? issue.path.join(".") : "(env)";
      return `${name}: ${issue.message}`;
    }),
  );
}

let cached: AppConfig | undefined;

/** Liest `process.env` genau einmal pro Prozess; `main.ts` ruft das vor dem Nest-Start auf (Fail-fast). */
export function loadConfig(): AppConfig {
  cached ??= parseConfig(process.env);
  return cached;
}
