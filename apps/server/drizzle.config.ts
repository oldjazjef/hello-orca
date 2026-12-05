import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  // Für `generate` nicht nötig, für `drizzle-kit migrate/studio` schon.
  dbCredentials: { url: process.env["DATABASE_URL"] ?? "postgres://orca:change-me@localhost:5432/orca" },
});
