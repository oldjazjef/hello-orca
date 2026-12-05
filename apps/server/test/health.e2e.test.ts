import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { HealthResponse } from "@orca/protocol";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/env.js";
import { DATABASE } from "../src/db/database.module.js";
import * as schema from "../src/db/schema.js";
import { DatabaseHealthIndicator } from "../src/health/database.health.js";
import { HealthController } from "../src/health/health.controller.js";
import { TerminusModule } from "@nestjs/terminus";

const databaseUrl = process.env["DATABASE_URL"];

describe("GET /api/health (Datenbank nicht erreichbar)", () => {
  let app: INestApplication;
  const sql = postgres("postgres://orca:x@127.0.0.1:1/orca", { connect_timeout: 2, max: 1 });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule],
      controllers: [HealthController],
      providers: [DatabaseHealthIndicator, { provide: DATABASE, useValue: drizzle(sql, { schema }) }],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    await app.listen(0);
  });

  afterAll(async () => {
    await app.close();
    await sql.end({ timeout: 1 });
  });

  it("antwortet mit 503 und status=error", async () => {
    const res = await fetch(`${await app.getUrl()}/api/health`);
    expect(res.status).toBe(503);
    const body = HealthResponse.parse(await res.json());
    expect(body.status).toBe("error");
    expect(body.error?.["database"]?.status).toBe("down");
  });
});

describe.skipIf(databaseUrl === undefined)("GET /api/health (mit Postgres)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    // Die Config liest process.env einmalig; DATABASE_URL ist hier gesetzt (skipIf).
    parseConfig(process.env);
    const { createApp } = await import("../src/app.js");
    app = await createApp();
    await app.listen(0); // init() führt auch die Migrationen aus
  });

  afterAll(async () => {
    await app.close();
  });

  it("antwortet mit 200 und status=ok", async () => {
    const res = await fetch(`${await app.getUrl()}/api/health`);
    expect(res.status).toBe(200);
    const body = HealthResponse.parse(await res.json());
    expect(body.status).toBe("ok");
    expect(body.details["database"]?.status).toBe("up");
  });
});
