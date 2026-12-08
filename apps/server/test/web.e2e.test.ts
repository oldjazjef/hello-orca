import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { TerminusModule } from "@nestjs/terminus";
import { HealthResponse } from "@orca/protocol";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/env.js";
import { DATABASE } from "../src/db/database.module.js";
import * as schema from "../src/db/schema.js";
import { DatabaseHealthIndicator } from "../src/health/database.health.js";
import { HealthController } from "../src/health/health.controller.js";
import { webStaticOptions } from "../src/web/web.module.js";
import { ServeStaticModule } from "@nestjs/serve-static";

const indexHtml = "<!doctype html><title>hello-orca-Test</title><orca-root></orca-root>";
const silentLogger = { warn: () => undefined, log: () => undefined };

async function createTestApp(webDistDir: string): Promise<{ app: NestExpressApplication; sql: postgres.Sql }> {
  const config = parseConfig({ DATABASE_URL: "postgres://orca:x@127.0.0.1:1/orca", WEB_DIST_DIR: webDistDir });
  const sql = postgres(config.databaseUrl, { connect_timeout: 2, max: 1 });
  // NestFactory statt Test.createTestingModule: ServeStatic wählt den Loader anhand des beim Erzeugen vorhandenen HTTP-Adapters.
  @Module({
    imports: [TerminusModule, ServeStaticModule.forRoot(...webStaticOptions(config, silentLogger))],
    controllers: [HealthController],
    providers: [DatabaseHealthIndicator, { provide: DATABASE, useValue: drizzle(sql, { schema }) }],
  })
  class TestAppModule {}
  Logger.overrideLogger(false);
  const app = await NestFactory.create<NestExpressApplication>(TestAppModule);
  app.setGlobalPrefix("api");
  await app.listen(0);
  return { app, sql };
}

describe("Auslieferung der Web-Oberfläche", () => {
  let dir: string;
  let app: NestExpressApplication;
  let sql: postgres.Sql;
  let baseUrl: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "orca-web-"));
    await writeFile(join(dir, "index.html"), indexHtml);
    await writeFile(join(dir, "main.js"), "console.log('ok');");
    ({ app, sql } = await createTestApp(dir));
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
    await sql.end({ timeout: 1 });
    await rm(dir, { recursive: true, force: true });
  });

  it("liefert index.html unter /", async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(indexHtml);
  });

  it("liefert Asset-Dateien direkt", async () => {
    const res = await fetch(`${baseUrl}/main.js`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("console.log");
  });

  it("fällt bei unbekannten Pfaden auf index.html zurück (SPA)", async () => {
    const res = await fetch(`${baseUrl}/some/deep/route`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(indexHtml);
  });

  it("lässt /api/health unberührt (JSON, 503 ohne Datenbank)", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(503);
    expect(HealthResponse.parse(await res.json()).status).toBe("error");
  });

  it("liefert für unbekannte /api-Pfade kein index.html", async () => {
    const res = await fetch(`${baseUrl}/api/unbekannt`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).not.toContain("text/html");
  });
});

describe("webStaticOptions ohne Build", () => {
  it("liefert keine Optionen und warnt, wenn der Ordner fehlt", () => {
    const warnings: string[] = [];
    const config = parseConfig({ DATABASE_URL: "postgres://orca:x@127.0.0.1:1/orca", WEB_DIST_DIR: "/gibt/es/nicht" });
    const options = webStaticOptions(config, { warn: (m: string) => warnings.push(m), log: () => undefined });
    expect(options).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});
