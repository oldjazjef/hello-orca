import { Global, Inject, Module, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import * as schema from "./schema.js";

export type Database = PostgresJsDatabase<typeof schema>;
export type SqlClient = postgres.Sql;
/** Der Datenbankzugriff innerhalb von `db.transaction(...)`. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export const SQL_CLIENT = Symbol("ORCA_SQL_CLIENT");
export const DATABASE = Symbol("ORCA_DATABASE");

/** Ordner mit den generierten SQL-Migrationen (`apps/server/drizzle`), relativ zu src/ bzw. dist/. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Führt Migrationen beim Start aus (FR-SRV-13) und schliesst den Pool beim Shutdown. */
class DatabaseLifecycle implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SQL_CLIENT) private readonly sql: SqlClient,
  ) {}

  async onModuleInit(): Promise<void> {
    await migrate(this.db, { migrationsFolder: MIGRATIONS_FOLDER });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.sql.end({ timeout: 5 });
  }
}

@Global()
@Module({
  providers: [
    {
      provide: SQL_CLIENT,
      inject: [CONFIG],
      useFactory: (config: AppConfig): SqlClient => postgres(config.databaseUrl, { max: 10 }),
    },
    {
      provide: DATABASE,
      inject: [SQL_CLIENT],
      useFactory: (sql: SqlClient): Database => drizzle(sql, { schema }),
    },
    DatabaseLifecycle,
  ],
  exports: [DATABASE, SQL_CLIENT],
})
export class DatabaseModule {}
