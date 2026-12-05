# @orca/server

Backend von Orca (NestJS 12, ESM, TypeScript strict): Chat, Verbindungen zu den Hosts und API.
Aktueller Umfang: Grundgerüst mit typisierter Konfiguration, PostgreSQL-Anbindung (Drizzle ORM, postgres.js), automatischen Migrationen beim Start und dem Health-Endpoint.

## Lokal starten

Voraussetzungen: Node 22, pnpm 9, eine PostgreSQL-Datenbank (z. B. `docker compose up -d postgres` aus dem Repo-Root und dann `postgres` in der URL durch `localhost` ersetzen; dafür muss Port 5432 veröffentlicht oder ein lokales Postgres vorhanden sein).

```bash
pnpm install
export DATABASE_URL=postgres://orca:change-me@localhost:5432/orca
pnpm --filter @orca/server build
pnpm --filter @orca/server start      # lauscht auf http://localhost:3000
curl http://localhost:3000/api/health
```

Beim Start werden ausstehende Migrationen aus `apps/server/drizzle/` automatisch ausgeführt (FR-SRV-13), bevor der Server Verbindungen annimmt. Bei ungültiger Konfiguration bricht der Start mit einer Liste der fehlerhaften Variablen ab.

## Umgebungsvariablen

Die Variablen werden einmalig beim Start mit Zod validiert (`src/config/env.ts`). Leere Werte gelten als nicht gesetzt.

| Variable | Pflicht | Standard | Bedeutung |
|---|---|---|---|
| `DATABASE_URL` | ja | – | PostgreSQL-URL (`postgres://` oder `postgresql://`) |
| `PORT` | nein | `3000` | HTTP-Port |
| `ORCA_PUBLIC_URL` | nein | `localhost` | Öffentliche Adresse der Instanz (auch von Caddy verwendet) |
| `ORCA_TLS_MODE` | nein | `auto` | `auto`, `internal` oder `off` |
| `ORCA_ADMIN_EMAIL` | nein | – | E-Mail-Adresse des Instanz-Admins |
| `NODE_ENV` | nein | `development` | `development`, `production` oder `test` |

## Skripte

| Skript | Beschreibung |
|---|---|
| `build` | baut `@orca/protocol` und kompiliert den Server nach `dist/` |
| `dev` | Watch-Build (`tsc --watch`) und `node --watch dist/main.js`, lädt `../../.env` falls vorhanden |
| `start` | startet `node dist/main.js` |
| `typecheck` | `tsc --noEmit` inkl. Tests und Konfigurationsdateien |
| `lint` | ESLint (typescript-eslint, `strictTypeChecked`) |
| `test` | Vitest: Config-Tests immer, `GET /api/health` mit echter Datenbank nur wenn `DATABASE_URL` gesetzt ist |
| `db:generate` | erzeugt nach Schema-Änderungen in `src/db/schema.ts` eine neue SQL-Migration in `drizzle/` (diese einchecken) |

## Aufbau

```
src/
├── main.ts            Start: Config laden, Migrationen, listen
├── app.ts             createApp(): globaler Prefix `api`, Shutdown-Hooks
├── config/            Zod-Schema, `AppConfig`-Typ, Provider (`@Inject(CONFIG)`)
├── db/                Drizzle-Schema, DatabaseModule (`@Inject(DATABASE)`)
└── health/            GET /api/health (Terminus, DB-Ping)
drizzle/               generierte SQL-Migrationen
```

`GET /api/health` antwortet mit 200, wenn `SELECT 1` gelingt, sonst mit 503. Das Antwortformat ist als `HealthResponse` in `@orca/protocol` definiert.
