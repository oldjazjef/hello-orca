# @orca/server

Backend von Orca (NestJS 12, ESM, TypeScript strict): Chat, Verbindungen zu den Hosts und API.
Aktueller Umfang: typisierte Konfiguration, PostgreSQL-Anbindung (Drizzle ORM, postgres.js), automatische Migrationen beim Start, Health-Endpoint, lokale Konten mit Cookie-Sessions und der Setup-Assistent für die Ersteinrichtung.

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
| `NODE_ENV` | nein | `development` | `development`, `production` oder `test`; nur in `production` bekommt das Session-Cookie das Attribut `Secure` |
| `ORCA_LOGIN_RATE_LIMIT` | nein | `10` | erlaubte Login-Versuche pro IP und Minute |

## Skripte

| Skript | Beschreibung |
|---|---|
| `build` | baut `@orca/protocol` und kompiliert den Server nach `dist/` |
| `dev` | Watch-Build (`tsc --watch`) und `node --watch dist/main.js`, lädt `../../.env` falls vorhanden |
| `start` | startet `node dist/main.js` |
| `typecheck` | `tsc --noEmit` inkl. Tests und Konfigurationsdateien |
| `lint` | ESLint (typescript-eslint, `strictTypeChecked`) |
| `test` | Vitest: Unit-Tests (Konfiguration, Zod-Schemas, Passwort-Hashing) immer; die e2e-Tests (Health, Setup, Login, Sessions, Rate-Limit) nur mit `DATABASE_URL`. Sie **leeren die Tabellen** `users`, `sessions`, `workspaces`, `workspace_members` und `instance_settings`: eine eigene Test-Datenbank verwenden, z. B. `createdb orca_test` und `DATABASE_URL=postgres://orca:…@localhost:5432/orca_test` |
| `db:generate` | erzeugt nach Schema-Änderungen in `src/db/schema.ts` eine neue SQL-Migration in `drizzle/` (diese einchecken) |

## Aufbau

```
src/
├── main.ts            Start: Config laden, Migrationen, listen
├── app.ts             createApp(): globaler Prefix `api`, Shutdown-Hooks, Proxy-Vertrauen
├── config/            Zod-Schema, `AppConfig`-Typ, Provider (`@Inject(CONFIG)`)
├── db/                Drizzle-Schema, DatabaseModule (`@Inject(DATABASE)`)
├── common/            `ZodBody(schema)` (Body-Validierung mit Schemas aus @orca/protocol), `JsonOnlyGuard`
├── auth/              Login/Logout/Me, Sessions, Argon2id, globaler `AuthGuard`, `@Public()`, `@CurrentUser()`
├── setup/             Setup-Assistent: GET /api/setup/status, POST /api/setup
├── workspaces/        GET /api/workspaces (Workspaces des angemeldeten Benutzers)
└── health/            GET /api/health (Terminus, DB-Ping)
drizzle/               generierte SQL-Migrationen
```

`GET /api/health` antwortet mit 200, wenn `SELECT 1` gelingt, sonst mit 503. Das Antwortformat ist als `HealthResponse` in `@orca/protocol` definiert.

## Konten, Sessions und Setup

| Endpunkt | Zugriff | Beschreibung |
|---|---|---|
| `GET /api/setup/status` | öffentlich | `{ "setupRequired": boolean }` |
| `POST /api/setup` | öffentlich, einmalig | legt Instanz-Einstellungen, Admin (`is_instance_admin`), ersten Workspace (Admin als `owner`) an und meldet den Admin an. Läuft in einer Transaktion mit Advisory-Lock, parallele Aufrufe können keine zweite Einrichtung erzeugen. Nach Abschluss immer `409`. |
| `POST /api/auth/login` | öffentlich | E-Mail und Passwort, setzt das Session-Cookie; per IP begrenzt (`429`) |
| `POST /api/auth/logout` | angemeldet | beendet die aktuelle Session |
| `POST /api/auth/logout-all` | angemeldet | beendet alle Sessions des Benutzers (FR-AUTH-03) |
| `GET /api/auth/me` | angemeldet | Profil des angemeldeten Benutzers |
| `GET /api/workspaces` | angemeldet | Workspaces des Benutzers mit Rolle |

- **Passwörter:** Argon2id (`@node-rs/argon2`, 19 MiB, 2 Durchläufe, 1 Thread), mindestens 10 Zeichen. Beim Login mit unbekannter E-Mail wird trotzdem gehasht, damit die Antwortzeit nichts verrät.
- **Sessions:** 32 zufällige Bytes als Token im Cookie `orca_session` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in `production`). In der Datenbank steht nur der SHA-256 des Tokens. Eine Session läuft nach 30 Tagen ab; bei Aktivität (höchstens alle 5 Minuten) werden `last_seen_at` und Ablaufdatum verlängert und das Cookie erneuert.
- **Autorisierung:** Ein globaler `AuthGuard` verlangt für jeden Endpunkt eine gültige Session, ausser er ist mit `@Public()` markiert. `@CurrentUser()` liefert den Benutzer typisiert.
- **Validierung:** Jeder Request-Body wird mit `@ZodBody(Schema)` gegen ein Schema aus `@orca/protocol` geprüft (`400` mit Liste `issues`). Das Web parst jede Antwort mit dem passenden Schema.
- **Registrierung:** Der Modus `invite_only` (Standard, `instance_settings.registration_mode`) ist gesetzt; es gibt bewusst keinen Registrierungs-Endpunkt. Einladungen folgen im nächsten Schritt.
- **Rate-Limit:** `@nestjs/throttler` mit dem Standard-Speicher im Arbeitsspeicher. Der Zähler ist pro Prozess und geht bei einem Neustart verloren; bei mehreren Replikas wäre er nicht gemeinsam und müsste in die Datenbank wandern (FR-SRV-04b). Hinter einem Reverse-Proxy im privaten Netz wird `X-Forwarded-For` ausgewertet (`trust proxy`).

### CSRF-Schutz

Das Session-Cookie hat `SameSite=Lax`: Browser senden es bei Cross-Site-`POST`/`PUT`/`PATCH`/`DELETE` nicht mit. Zusätzlich verlangt der globale `JsonOnlyGuard` für alle verändernden Methoden `Content-Type: application/json` (sonst `415`). Cross-Site-Formulare können diesen Typ nicht senden, und ein Cross-Origin-`fetch` mit diesem Typ löst einen CORS-Preflight aus, den der Server nie freigibt. `GET` ändert nie Daten. Voraussetzung: kein CORS einschalten und keine Endpunkte ergänzen, die andere Body-Formate akzeptieren (z. B. Formulare oder Datei-Uploads ohne eigenen Schutz).
