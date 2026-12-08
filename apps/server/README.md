# @orca/server

Backend von hello-orca (NestJS 12, ESM, TypeScript strict): Chat, Verbindungen zu den Hosts und API.
Aktueller Umfang: typisierte Konfiguration, PostgreSQL-Anbindung (Drizzle ORM, postgres.js), automatische Migrationen beim Start, Health-Endpoint, lokale Konten mit Cookie-Sessions, der Setup-Assistent für die Ersteinrichtung, Workspaces mit Rollen, Einladungslinks, Projekte mit Git-Repositories, ein Audit-Log sowie Hosts und Runner (Beitritt per Token, WebSocket-Verbindung der Hosts, Runner pro Projekt) und die Werkzeuge der Agenten (`post_message`, `ask_human`, `read_messages`; Fragen an Menschen mit Antwort im Thread).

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
| `ORCA_HOST_HEARTBEAT_INTERVAL_MS` | nein | `15000` | Heartbeat-Intervall, das der Server den Hosts im `welcome` mitteilt (mindestens 50) |
| `ORCA_HOST_OFFLINE_TIMEOUT_MS` | nein | `45000` | ohne Heartbeat in dieser Zeit gilt ein Host als offline, seine Runner als gestoppt (mindestens 50) |
| `ORCA_HOST_SWEEP_INTERVAL_MS` | nein | `5000` | Intervall der Offline-Prüfung (mindestens 50) |
| `ORCA_JOB_TIMEOUT_MS` | nein | `3600000` | Zeitlimit je Job, wird beim Anlegen des Jobs übernommen (60000 bis 86400000) |
| `ORCA_JOB_MAX_TURNS` | nein | `100` | Rundenlimit je Job, wird im `assignJob` an den Host gesendet (1 bis 1000) |
| `ORCA_JOB_WATCHDOG_GRACE_MS` | nein | `60000` | Nachfrist nach dem Zeitlimit, bevor ein Job ohne Ergebnis als fehlgeschlagen gilt (mindestens 0) |
| `ORCA_JOB_WATCHDOG_INTERVAL_MS` | nein | `5000` | Intervall der Zeitlimit-Prüfung (mindestens 50) |
| `ORCA_USAGE_LIMIT_FALLBACK_MS` | nein | `1800000` | Wartezeit eines Jobs, wenn die CLI ihr Nutzungslimit meldet, ohne die Rücksetzung zu nennen (mindestens 1000) |
| `ORCA_AUTO_MERGE_INTERVAL_MS` | nein | `30000` | Intervall, in dem hello-orca Change Sets mit Auto-Merge, die auf Checks warten, neu abfragen lässt (mindestens 50) |
| `ORCA_DATA_DIR` | nein | `apps/server/data` (Image: `/data`, Volume `orca-data`) | Ordner für Dateien des Servers; die Ablage liegt unter `files/<Projekt>/` |
| `ORCA_FILE_MAX_BYTES` | nein | `26214400` (25 MiB) | grösste Datei in der Ablage eines Projekts |
| `ORCA_PROJECT_FILES_MAX_BYTES` | nein | `2147483648` (2 GiB) | Obergrenze aller Dateien der Ablage eines Projekts |

## Skripte

| Skript | Beschreibung |
|---|---|
| `build` | baut `@orca/protocol` und kompiliert den Server nach `dist/` |
| `dev` | Watch-Build (`tsc --watch`) und `node --watch dist/main.js`, lädt `../../.env` falls vorhanden |
| `start` | startet `node dist/main.js` |
| `typecheck` | `tsc --noEmit` inkl. Tests und Konfigurationsdateien |
| `lint` | ESLint (typescript-eslint, `strictTypeChecked`) |
| `test` | Vitest: Unit-Tests (Konfiguration, Zod-Schemas inkl. Host-Protokoll, Passwort-Hashing) immer; die e2e-Tests (Health, Setup, Login, Sessions, Rate-Limit, Einladungen, Workspaces und Rollen, Projekte und Repositories, Audit, Hosts und Runner inkl. WebSocket) nur mit `DATABASE_URL`. Sie **leeren alle Tabellen** (u. a. `users`, `sessions`, `workspaces`, `invitations`, `projects`, `audit_log`): eine eigene Test-Datenbank verwenden, z. B. `createdb orca_test` und `DATABASE_URL=postgres://orca:…@localhost:5432/orca_test` |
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
├── workspaces/        Workspaces, Mitglieder und Rollen; `WorkspaceAccessGuard` mit `@RequireRole()` und `@Membership()`
├── invitations/       Einladungslinks verwalten und annehmen (öffentlich)
├── projects/          Projekte und Repositories
├── hosts/             Hosts (Beitritt, Verwaltung), Runner pro Projekt, WebSocket-Gateway der Hosts
├── agent-tools/       Werkzeuge der Agenten: `agentRequest` beantworten, Fragen beantworten und schliessen
├── audit/             Audit-Log pro Workspace (`AuditService.record` in der Transaktion der Änderung)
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
- **Registrierung:** Der Modus `invite_only` (Standard, `instance_settings.registration_mode`) ist gesetzt; es gibt bewusst keinen freien Registrierungs-Endpunkt. Neue Konten entstehen nur über `POST /api/invitations/:token/accept` (siehe unten).
- **Rate-Limit:** `@nestjs/throttler` mit dem Standard-Speicher im Arbeitsspeicher. Der Zähler ist pro Prozess und geht bei einem Neustart verloren; bei mehreren Replikas wäre er nicht gemeinsam und müsste in die Datenbank wandern (FR-SRV-04b). Hinter einem Reverse-Proxy im privaten Netz wird `X-Forwarded-For` ausgewertet (`trust proxy`).

## Team-Vorlagen, Projekt-Teams und Berechtigungen (FR-TEAM-01..03, Schritt 7a)

- **Endpunkte:** `…/team-templates` (Workspace-Vorlagen; Lesen für Mitglieder, Anlegen, Ändern und Löschen für Owner und Admins) und `…/projects/:projectId/teams` (Projekt-Teams: Instanziieren einer Vorlage per `templateId`, Ändern, Entfernen; für alle Mitglieder).
- **Agents:** Jeder Agent hat `capability` (frei definierbar, z. B. `claude`, `codex`) und `permissions`: `mode` (`read_only`, `edit`, `edit_and_run`, `full`; Standard `edit`) und `allowedCommands` (bis 50 Prefixe, je höchstens 200 Zeichen, keine Zeilenumbrüche und Shell-Operatoren; nur für `edit_and_run`). Die Migration `0007_agent_permissions` setzt bestehende Agents auf `edit`.
- **`full` nur für Owner und Admins (403):** Ein Mitglied darf `full` weder in einer Vorlage (dort ohnehin nur Owner und Admins) noch beim Instanziieren einer Vorlage, noch im Projekt-Team neu setzen. Ein bestehender `full`-Agent darf es unverändert weiter speichern (`assertMayGrantFull` in `src/teams/permission-rules.ts`).
- **Codex und `edit_and_run`:** Für Agents mit Capability `codex` wird `edit_and_run` abgelehnt (400); Codex kennt keine Befehlsprefixe je Lauf.
- **Snapshot am Job:** Modus und Befehle werden beim Anlegen des Jobs in `jobs.permission_mode` und `jobs.allowed_commands` kopiert (wie Prompt und Capability) und mit `assignJob` an den Host gesendet. Eine spätere Änderung am Agent wirkt nur auf neue Jobs; ein erneuter Versuch übernimmt den Stand des ursprünglichen Jobs.

## Workspaces, Einladungen, Projekte, Audit

Alle Endpunkte verlangen eine Anmeldung, ausser die beiden öffentlichen Einladungs-Endpunkte. Body-Schemas stehen in `@orca/protocol` (`workspaces.ts`).

| Endpunkt | Rolle | Beschreibung |
|---|---|---|
| `POST /api/workspaces` | angemeldet | erstellt einen Workspace, der Ersteller wird Owner (FR-WS-01) |
| `GET /api/workspaces/:id` | Mitglied | Workspace mit eigener Rolle und allen Mitgliedern |
| `PATCH /api/workspaces/:id/members/:userId` | Owner, Admin | Rolle ändern, Body `{ "role": "owner"\|"admin"\|"member" }` |
| `DELETE /api/workspaces/:id/members/:userId` | Owner, Admin | Mitglied entfernen (auch sich selbst) |
| `POST /api/workspaces/:id/invitations` | Owner, Admin | erstellt einen Einladungslink; Body (alle Felder optional): `role` (`member`\|`admin`, Standard `member`), `expiresInDays` (Standard 7), `maxUses` (Standard 1). Der volle Link `${publicUrl}/invite/<token>` steht **nur in dieser Antwort** |
| `GET /api/workspaces/:id/invitations` | Owner, Admin | Einladungen mit Status (`active`, `expired`, `revoked`, `exhausted`), ohne Token |
| `DELETE /api/workspaces/:id/invitations/:invitationId` | Owner, Admin | widerruft eine Einladung |
| `GET /api/invitations/:token` | öffentlich | Instanz-Name, Workspace-Name, `requiresRegistration` (keine gültige Session) |
| `POST /api/invitations/:token/accept` | öffentlich | angemeldet (Body `{}`): tritt bei. Nicht angemeldet: Body `{ email, displayName, password }` legt das Konto an, tritt bei und setzt das Session-Cookie |
| `POST/GET /api/workspaces/:id/projects` | Mitglied | Projekt anlegen (Name, Beschreibung) bzw. aktive Projekte auflisten |
| `GET /api/workspaces/:id/projects/:projectId` | Mitglied | Projekt mit Repositories |
| `POST/GET /api/workspaces/:id/projects/:projectId/repositories` | Mitglied | Repository hinzufügen (`url`, `alias`, `defaultBranch`, Standard `main`) bzw. auflisten |
| `DELETE /api/workspaces/:id/projects/:projectId/repositories/:repositoryId` | Mitglied | Repository entfernen |
| `GET /api/workspaces/:id/audit` | Owner, Admin | die neuesten 200 Audit-Einträge |

- **404 statt 403:** Der `WorkspaceAccessGuard` (`@UseGuards`, optional `@RequireRole("owner", "admin")`) antwortet Nicht-Mitgliedern und bei ungültigen IDs mit `404`, damit fremde Workspaces nicht auffindbar sind. Mitglieder mit zu geringer Rolle bekommen `403`. `@Membership()` liefert die geprüfte Mitgliedschaft typisiert.
- **Rollenregeln:** Nur Owner dürfen Owner ernennen, ändern oder entfernen. Der letzte Owner kann weder herabgestuft noch entfernt werden (`409`); die Prüfung läuft unter einer Zeilensperre auf dem Workspace, parallele Änderungen können sie nicht umgehen.
- **Einladungen:** Der Token (32 zufällige Bytes, base64url) wird nie gespeichert, nur sein SHA-256 (`invitations.token_hash`). Beim Annehmen wird die Einladungszeile mit `SELECT … FOR UPDATE` gesperrt; Nutzungszähler und `CHECK use_count <= max_uses` verhindern Überbuchung. Unbekannter Token: `404`. Abgelaufen, widerrufen oder aufgebraucht: `410`. Bereits Mitglied oder E-Mail-Adresse schon vergeben: `409` (die Einladung wird dann nicht verbraucht).
- **Repositories:** `url` muss `https://host/pfad`, `ssh://[benutzer@]host[:port]/pfad` oder `git@host:pfad` sein; Zugangsdaten in der URL werden abgelehnt (es werden keine Geheimnisse gespeichert). `alias` muss `^[a-z0-9][a-z0-9-]{0,62}$` entsprechen (wird im Runner als Ordnername verwendet; zusätzlich als `CHECK` in der Datenbank) und ist pro Projekt eindeutig (`409`).
- **Audit-Log:** `invitation.created`, `invitation.revoked`, `invitation.accepted`, `member.role_changed`, `member.removed`, `host.enrolled`, `host.revoked`, `runner.policy_changed`, jeweils in derselben Transaktion wie die Änderung.

## Hosts und Runner

Ein *Host* ist eine Maschine eines Benutzers mit `orca-host` (siehe [apps/host](../host/README.md)), ein *Runner* ein Docker-Container pro Projekt auf einem Host. Alle Schemas stehen in `@orca/protocol` (`host-api.ts` für REST, `host.ts` für das Drahtprotokoll).

| Endpunkt | Zugriff | Beschreibung |
|---|---|---|
| `POST /api/workspaces/:id/hosts/registration-tokens` | Mitglied | erzeugt einen einmaligen Token (1 Stunde gültig) und gibt `{ join, expiresAt }` zurück; `join` ist der Befehl `orca-host join <publicUrl>/hosts/join/<token>` und steht **nur in dieser Antwort**. In der Datenbank liegt nur der SHA-256 |
| `POST /api/hosts/enroll` | öffentlich (Token) | Body `{ registrationToken, name }`; tauscht den Token einmalig gegen `{ hostId, hostToken, workspaceId }` (Host-Token langlebig, nur der Hash wird gespeichert). Unbekannt `404`, benutzt oder abgelaufen `410`. Audit `host.enrolled` |
| `GET /api/workspaces/:id/hosts` | Mitglied | Hosts mit Status (`online`, `offline`, `paused`), Besitzer, Capabilities, Ressourcen, Limit und aktiven Runnern |
| `PATCH /api/workspaces/:id/hosts/:hostId` | Besitzer des Hosts | `{ paused?, maxRunners? }` (1 bis 32); der verbundene Host bekommt die neuen Einstellungen sofort. Andere Mitglieder: `403` |
| `DELETE /api/workspaces/:id/hosts/:hostId` | Besitzer des Hosts | widerruft das Token, stoppt die Runner, trennt die Verbindung (Close-Code 4403). Audit `host.revoked` |
| `POST /api/workspaces/:id/projects/:projectId/runners` | Mitglied, nur auf eigenem Host | Body `{ hostId }`; legt den Runner (`starting`, Policy `own_only`) an und sendet `startRunner`. `409`, wenn der Host offline, pausiert, nicht verbunden oder ausgelastet ist oder für das Projekt dort schon ein Runner läuft; `403` bei fremdem Host |
| `GET /api/workspaces/:id/projects/:projectId/runners` | Mitglied | alle Runner des Projekts inkl. Host, Besitzer, Zustand und Policy (aktive zuerst) |
| `PATCH .../runners/:runnerId` | Besitzer des Runners | `{ policy: "own_only" \| "approval" \| "everyone" }`; Audit `runner.policy_changed` |
| `POST .../runners/:runnerId/stop` | Besitzer des Runners | setzt den Runner auf `stopped` und sendet `stopRunner` |

Die Policy wird gespeichert und angezeigt; durchgesetzt wird sie erst, wenn es Jobs gibt. Beim Entfernen eines Mitglieds werden dessen Hosts und Runner noch **nicht** automatisch gestoppt (FR-WS-04, offen).

### WebSocket-Protokoll der Hosts (`/api/hosts/connect`)

Der Host verbindet sich **ausgehend** per WebSocket (FR-SRV-08). Der Endpunkt hängt als `ws`-Server (`noServer`) am `upgrade`-Ereignis des Nest-HTTP-Servers, läuft also auf demselben Port wie die API; Caddy reicht WebSockets mit `reverse_proxy` ohne weitere Konfiguration durch. Bewusst kein `@nestjs/platform-ws`/Gateway: Dessen Nachrichtenformat (`{ event, data }`) und die Handler-Dekoratoren liessen sich nicht ohne Type-Assertions an die Zod-Unions anbinden; so wird jede Nachricht direkt mit `HostToServerMessage` bzw. `ServerToHostMessage` geparst. Alle Nachrichten sind JSON-Text mit Diskriminator `type`; ungültige Nachrichten schliessen die Verbindung (4400).

| Richtung | `type` | Inhalt |
|---|---|---|
| Host → Server | `hello` | `protocolVersion`, `hostId`, `token`, `version`, `capabilities[{name, version?}]`, `resources{cpus, memoryMb}`, `runners[]` (Zustand der Container auf dem Host); muss die erste Nachricht sein (Timeout 10 s) |
| Host → Server | `heartbeat` | `runners[]`; alle 15 s |
| Host → Server | `runnerStatus` | `runnerId`, `state` (`starting`, `running`, `stopped`, `failed`), `error?` |
| Server → Host | `welcome` | `protocolVersion`, `heartbeatIntervalMs`, `settings{maxRunners, paused}` |
| Server → Host | `reject` | `code` (`unauthorized`, `revoked`, `incompatible_version`, `protocol_violation`), `reason` (deutsch), danach schliesst der Server (Codes 4401, 4403, 4426, 4400) |
| Server → Host | `heartbeatAck`, `settings` | Bestätigung bzw. geänderte Einstellungen |
| Server → Host | `startRunner` | `runnerId`, `projectId`, `repositories[{alias, url, defaultBranch}]` |
| Server → Host | `stopRunner` | `runnerId` |
| Server → Host | `assignJob` | `jobId`, `jobNumber`, `projectId`, `runnerId`, `branch` (`orca/job-<nummer>`), `repositories[]`, `prompt{team, agent, instruction}`, `limits{timeoutMs, maxTurns}`, `capability` (`claude` oder `codex`: welche CLI der Host startet), `permissions{mode, allowedCommands[]}` (Berechtigungsmodus des Agents, Schritt 7a), `commitTrailer` (`Orca-Job: #<nummer>`) |
| Server → Host | `cancelJob` | `jobId`, `runnerId` |
| Host → Server | `jobStatus` | `jobId`, `status` (`running`, `waiting_for_input`, …), `error?` |
| Host → Server | `jobOutput` | `jobId`, `seq` (je Job ab 1, ohne Lücke), `chunks[{kind: text, tool, status, error; text}]` (höchstens 16 KB) |
| Host → Server | `agentRequest` | `jobId`, `requestId` (UUID, vom MCP-Server erzeugt), `call{tool, input}`; `tool` ist `post_message`, `ask_human` oder `read_messages`, `input` ist je Werkzeug geprüft |
| Server → Host | `agentResponse` | `jobId`, `requestId`, `outcome`: `{ok: true, result}` oder `{ok: false, error}` (deutsche Meldung für Claude) |
| Host → Server | `jobResult` | `jobId`, `status` (`succeeded`, `failed`, `cancelled`), `error?`, `summary?`, `repositories[{alias, branch, pushed, commitCount, pullRequestUrl?, compareUrl?, error?}]` |

- **Version (FR-SRV-13):** Vor allem anderen wird `protocolVersion` geprüft (`HOST_PROTOCOL_VERSION`, aktuell 5; Version 4 brachte `agentRequest`/`agentResponse`, Version 5 bringt `capability` und `permissions` im `assignJob`). Ein Host unter Version 5 wird mit `incompatible_version` und der deutschen Aufforderung zum Aktualisieren abgewiesen, bevor die übrigen Felder geparst werden.
- **Authentifizierung:** `hostId` plus Token im `hello`; der SHA-256 des Tokens wird zeitkonstant mit `hosts.token_hash` verglichen. Unbekannt oder falsch `unauthorized`, widerrufen `revoked`. Eine neue Verbindung desselben Hosts ersetzt die alte (4409).
- **Heartbeat und Offline (FR-RUN-06):** Der Host sendet alle 15 s `heartbeat`, der Server aktualisiert `hosts.last_seen_at` und antwortet mit `heartbeatAck`. Eine periodische Prüfung setzt Hosts ohne Heartbeat seit 45 s auf `offline` und ihre aktiven Runner auf `stopped`; ein späterer Heartbeat macht den Host wieder `online`. Alle Werte sind über die `ORCA_HOST_*`-Variablen einstellbar. Laufende Jobs dieser Runner gehen zurück in die Queue (FR-RUN-06).
- **Abgleich nach `hello`:** Runner, die der Server als `starting` kennt, der Host aber nicht, bekommen `startRunner` erneut; als `running` bekannte, aber fehlende gelten als `stopped`; Container, die der Server nicht (mehr) als aktiv kennt, bekommen `stopRunner`.
- **Wiederholung:** Ein `agentRequest` mit bekannter `requestId` des Jobs erzeugt keinen zweiten Effekt; der Server antwortet mit dem gespeicherten Ergebnis (Tabelle `agent_requests`, Primärschlüssel `(job_id, request_id)`). Eine Anfrage, die noch läuft, wird beim Wiederholen nicht doppelt ausgeführt; die Antwort kommt, sobald sie vorliegt.
- **HA-Hinweis (FR-SRV-04b):** Die Datenbank ist die Quelle der Wahrheit für Status, Heartbeats und Runner. Die offenen Sockets liegen nur als Transport-Handle in `HostConnections` im Arbeitsspeicher. Mit mehreren Replikas müsste `HostConnections.send` über Postgres LISTEN/NOTIFY an die Replika weiterreichen, die den Socket hält (derzeit nicht umgesetzt); die Offline-Prüfung ist rein datenbankbasiert und idempotent.

## Jobs, Ausgabe und Change Set

- **Ausgabe (FR-JOB-06, FR-SRV-09):** Jeder `jobOutput` wird als Zeile in `job_output` gespeichert (Primärschlüssel `(job_id, seq)`). Ein bereits bekannter `seq` (Wiederholung nach einem Reconnect des Hosts) wird verworfen und nicht erneut gemeldet. Neue Blöcke gehen als Pub/Sub-Ereignis `jobOutput {projectId, jobId, seq}` an die Replikas; die Browser laden die Blöcke ab ihrem letzten `seq` über `GET .../jobs/:jobId/output?afterSeq=&limit=` nach. Die Antwort nennt `nextAfterSeq` (`null` am Ende). Einzelne Blöcke landen **nicht** im Chat.
- **Capability und Queue (FR-JOB-03/04):** Der Scheduler ordnet einen Job nur Runnern zu, deren Host die Capability des Agents meldet (`claude` oder `codex`). Fehlt sie, steht im Chat und in der Queue «Kein Runner mit Capability codex verfügbar.»; ist ein passender Runner ausgelastet, «Alle Runner mit Capability … sind ausgelastet.».
- **Ergebnis (FR-JOB-07, FR-MERGE-01/02):** Das `jobResult` setzt Status, `finished_at`, `error` und die Zusammenfassung (`jobs.summary`) und legt je Repository eine Zeile in `job_repositories` an (Change Set). Im Thread stehen eine Agent-Nachricht (Zusammenfassung, ersatzweise der letzte Textblock der Ausgabe) und eine `job_status`-Nachricht mit je Repository «PR: …», «Vergleich: …», «keine Änderungen» oder dem Fehler. Ergebnisse zu abgebrochenen oder bereits abgeschlossenen Jobs bleiben wirkungslos. Danach wird neu eingeplant, weil der Runner frei ist.
- **Nutzungslimit (FR-RUN-09):** Meldet ein fehlgeschlagener Job ein «Nutzungslimit», erscheint eine Systemnachricht im Hauptkanal: die Capability ist vorübergehend nicht verfügbar. Die Capability wird dabei nicht automatisch gesperrt; ein Eingriff ins Scheduling fehlt noch.
- **Zeitlimit (FR-JOB-09):** Jeder Job übernimmt Zeit- und Rundenlimit bei der Erstellung (Snapshot in `jobs.timeout_ms`, `jobs.max_turns`) und sendet sie im `assignJob`. Der Watchdog (`JobWatchdog`) prüft periodisch Jobs in `assigned`, `running` oder `waiting_for_input` (die Wartezeit auf eine Antwort zählt also mit): Ist seit `assigned_at` mehr als Zeitlimit plus Nachfrist vergangen und liegt kein Ergebnis vor, wird der Job `failed` und der Host bekommt `cancelJob`.
- **Erneuter Versuch (FR-JOB-10):** `POST .../jobs/:jobId/retry` ist für `failed` und `cancelled` erlaubt und liefert `201` mit dem neuen Job. Der neue Job übernimmt Agent, Auftrag, Repositories und Limits, bekommt eine neue Nummer und den Branch `orca/job-<nummer>`, verweist über `retry_of_job_id` auf den Ursprung und erhält einen eigenen Thread. Die Thread-Wurzel ist je Job eindeutig: Im alten Thread steht «Neuer Versuch: #<nummer>», die neue Wurzel ist eine Systemnachricht im Hauptkanal. Berechtigt sind wie beim Abbrechen der Ersteller, der Besitzer des Runners und Admins; sonst `403`, laufende Jobs `409`.
- **Agent-Werkzeuge (FR-MCP-02, 03, 05):** `AgentToolsService` (`src/agent-tools`) beantwortet `agentRequest` des Hosts. `post_message` legt eine Agent-Nachricht im Thread des Jobs an (`announce` per Pub/Sub). `read_messages` liest den Verlauf des Projekts: `scope` `thread` oder `main`, `limit` (Standard 20, höchstens 100), Cursor `before` für ältere Nachrichten und `mentionsMe`, das nur Nachrichten liefert, die den Agenten dieses Jobs erwähnen. `ask_human` legt eine Frage an (`agent_questions`, Status `pending`) und setzt den Job auf `waiting_for_input`; es gibt höchstens eine offene Frage je Job. Die nächste Antwort eines Menschen im Thread beantwortet sie: Sie wird in derselben Transaktion gespeichert, die Frage wird `answered`, der Job läuft wieder, und die wartende Anfrage bekommt die Antwort als `agentResponse` (`messageUpdated` aktualisiert die Ansicht). Endet der Job (Abbruch, Ergebnis, Zeitlimit oder verlorener Runner), wird die offene Frage `closed` und der Agent bekommt eine Fehlermeldung. Nicht laufende Jobs beantworten Werkzeuge mit einer Meldung zum Status; ein Werkzeugaufruf von einem anderen Host als dem des Jobs wird abgelehnt.
- **Detail:** `GET .../jobs/:jobId` liefert `repositories` (je Repository mit `prNumber`, `prState`, `mergeable`, `mergeCommitSha`, `mergeError`, `mergeOrder`), `summaryLength` und `changeSet` (oder `null`). Die Rechte `canApprove` und `canResolveConflicts` gelten für den anfragenden Benutzer; der Server prüft beim Ausführen erneut.

### Change Sets und Merge (FR-MERGE-01..05, FR-CHAT-06, FR-NOTI-01, Schritt 7b)

- **Anlegen:** Ein `jobResult` mit mindestens einem gepushten Repository, das einen PR hat, legt genau ein Change Set je Job an (`change_sets`, `job_id` eindeutig, Status `open`). Danach fragt der Server den PR-Stand einmal ab (`refreshChangeSet`). Die Nummer des PRs steht in `job_repositories.pr_number`.
- **Zustände** (`change_set_status`): `open`, `approved`, `merging`, `merged`, `partially_merged`, `conflict`, `failed`, `closed`. Der Stand je PR (`pr_state`): `open`, `merged`, `closed`, `conflict`, `unknown`; `null` heisst: kein PR.
- **Freigabe:** `POST .../jobs/:jobId/change-set/approve-and-merge`. Erlaubt sind Owner und Admins; der Ersteller des Jobs nur, wenn `projects.members_may_merge` gesetzt ist. Agents haben keinen Zugang. Verboten ist es bei `open` nicht mergebaren Änderungen: Ein Repository ohne PR macht das Change Set für hello-orca unmergebar («manuell mergen»), ein Konflikt oder ein PR ohne Stand («bitte Status aktualisieren») liefert `409` mit deutscher Begründung. Liegt der Runner des Jobs nicht auf einem verbundenen Host (`hosts.status = offline` oder Runner nicht `running`), liefert die Freigabe `409` mit «Runner von <Name> ist offline.». Bei Erfolg setzt der Server `approved`, schreibt `job_repositories.merge_order` (Reihenfolge aus `projects.merge_order`, nicht genannte Repositories alphabetisch hinter den genannten), setzt `merging` und sendet `mergeChangeSet` an den Host des Runners (`runnerId`, `repositories[{alias, prNumber, url, mergeOrder}]`, `method` aus `projects.merge_method`).
- **Merge-Einstellungen:** `GET|PUT .../projects/:projectId/merge-settings` mit `mergeOrder` (Aliasse, müssen Repositories des Projekts sein, je einmal), `mergeMethod` (`merge`, `squash`, Standard, `rebase`) und `membersMayMerge` (Standard `false`). Lesen darf jedes Mitglied, schreiben nur Owner und Admins (`403` sonst).
- **PR-Stand:** `POST .../change-set/refresh` sendet `refreshChangeSet`; der Host antwortet mit `prStatus`, der Server aktualisiert die Zeilen, bestimmt den Zustand neu (`statusAfterRefresh`) und publiziert `jobUpdated`. Während `approved` und `merging` bleibt der Zustand unverändert.
- **Bereit zur Freigabe (FR-NOTI-01):** Wird ein Change Set beim Abfragen bereit (alle PRs offen und mergebar), schreibt der Server einmalig eine Systemnachricht im Hauptkanal: `@<handle des Erstellers> Change Set #<n> ist bereit zur Freigabe`, mit Erwähnung. Nur In-App.
- **Ergebnis des Merges:** `mergeResult` (Status `merged`, `partially_merged`, `conflict`, `failed`) aktualisiert die Zeilen (`pr_state`, `merge_commit_sha`, `merge_error`) und den Zustand. Im Thread steht je Repository eine `job_status`-Nachricht und zum Schluss der Gesamtstand. Der Host mergt nur, wenn alle PRs vorab mergebar sind; GitHub kann Merges über mehrere Repositories nicht atomar ausführen, daher meldet ein Fehler nach dem ersten Merge `partially_merged` mit dem Stand je Repository.
- **Audit (FR-AUD-01/03):** `change_set.approved` (Freigabe), `change_set.merged` (gemergt), `change_set.merge_failed` (Konflikt, teilweise oder fehlgeschlagen). Akteur ist der Freigebende; ohne ihn (gelöschter Benutzer) entfällt der Eintrag.
- **Konfliktjob (FR-MERGE-05):** `POST .../jobs/:jobId/change-set/conflict-job`, nur im Zustand `conflict` und für dieselben Rollen wie beim erneuten Versuch. Der neue Job hat dieselbe Agent-Zuordnung, den Branch des Ursprungsjobs und das Flag `existing_branch`. Im `assignJob` steht dann `existingBranch: true`, der Host checkt den Remote-Branch aus (`origin/<branch>`) und liest den bestehenden PR statt einen neuen anzulegen. Der Auftrag verlangt, die Basis-Branches zu mergen und die Konflikte zu lösen.
- **Grenzen:** Die Zustellung läuft über den Socket der Replika, die den Host hält. Hält keine Replika den Socket, bleibt ein Change Set nach der Freigabe im Zustand `merging`; die Freigabe prüft deshalb vorab, ob der Runner läuft. Ein Konfliktjob setzt voraus, dass alle gepushten Repositories des Ursprungsjobs weiter auf dem Runner liegen. Ein Konfliktjob kann nicht automatisch nach dem Merge-Lauf starten.

### Koordinator, Pläne und Abhängigkeiten (FR-KOOR-01..05, FR-JOB-12, FR-MCP-04, Schritt 7c)

- **Koordinator je Projekt (FR-KOOR-01):** Jedes Projekt bekommt ein Team mit dem Agent `@koordinator` (Capability `claude`). Bei einer Kollision des Handles entsteht `koordinator-<6 hex>`. Das Team ist geschützt: Ändern oder Löschen liefert `409`. `GET|PUT .../projects/:projectId/coordinator` liest und setzt `planApprovalRequired` (Standard `true`) und den Prompt (höchstens 30000 Zeichen); Schreiben dürfen Owner und Admins. Eine `@koordinator`-Nachricht im Projekt legt einen Koordinator-Job an (`jobs.coordinator = true`), der im Thread läuft.
- **Werkzeuge des Koordinators (FR-MCP-04):** `request_job` stellt einen Auftrag an einen anderen Agent (`requested_by_job_id`, `request_depth`); je Job höchstens 10 Aufträge, Tiefe höchstens 3 (darüber «zu tief»). Mit `dependsOnCurrent` wartet der neue Auftrag auf den Abschluss des Auftraggebers. `propose_plan` speichert einen Plan (`plans`, `plan_tasks`, höchstens `PLAN_MAX_TASKS` = 20 Teilaufgaben). Die Abhängigkeiten zwischen den Teilaufgaben müssen ein azyklischer Graph sein; Ziele und Repositories werden gegen das Projekt geprüft. Die beiden Werkzeuge laufen über `CoordinatorToolsService` (`src/plans`), den der `HostGateway` aufruft; Agents ohne Koordinator-Rolle bekommen eine Fehlermeldung (`AgentToolsService`).
- **Plan-Zustände (FR-KOOR-03):** `proposed` → `approved` oder `rejected`; danach `executing` → `done` oder `failed`. Ohne Freigabepflicht startet der Plan sofort (`approved`). `GET .../plans/:planId` liefert den Plan mit `canEdit` und `canApprove` für den Anfragenden. `POST .../plans/:planId/approve` und `.../reject` sind Owner und Admins vorbehalten, sonst `403`; `PUT .../plans/:planId/tasks` ändert den Plan nur vor der Freigabe (Owner, Admins oder der Auftraggeber des Plans, `mayChangePlan`). Freigabe, Ablehnung und Änderung schreiben Audit-Einträge (`plan.approved`, `plan.rejected`, `plan.edited`); Die Einstellungen schreiben `coordinator.settings_changed`.
- **Ausführung (FR-KOOR-02):** `PlanProgressService` (in `JobsModule`) legt die Jobs je Teilaufgabe erst an, wenn sie startbar ist, und wertet den Plan nach jedem abgeschlossenen Job aus (`jobFinished`, `evaluate`). Eine Teilaufgabe hinter einem fehlgeschlagenen oder abgebrochenen Vorgänger gilt als blockiert; wenn alle übrigen Teilaufgaben endgültig sind, ist der Plan `failed`, sonst `done`.
- **Abhängigkeiten (FR-JOB-12):** Tabelle `job_dependencies` (Job wartet auf Job). Der Scheduler überspringt Jobs mit offenen Vorgängern und zeigt als Queue-Grund «Wartet auf #n»; ist ein Vorgänger fehlgeschlagen, steht «(fehlgeschlagen)» dabei. Erst nach dem Ende aller Vorgänger wird der Job eingeplant.
- **Umverteilen (FR-KOOR-04):** `POST .../jobs/:jobId/retarget` setzt den Agent eines wartenden Jobs neu (Körper `RetargetJobRequest`). Nur `queued` und keine Koordinator-Läufe; berechtigt sind Owner, Admins und der Ersteller des Jobs, sonst `403`. Audit: `job.retargeted`.
- **Migration:** `0009_coordinator_plans.sql` legt die Enum-Werte, Tabellen `job_dependencies`, `plans`, `plan_tasks` und die Spalten `projects.plan_approval_required`, `project_agents.coordinator` (teilweiser eindeutiger Index je Projekt), `jobs.coordinator`, `jobs.requested_by_job_id` und `jobs.request_depth` an. Der Datenschritt legt für bestehende Projekte das Koordinator-Team und den Agent an. Das Drahtprotokoll steht bei Version 7 (`HOST_PROTOCOL_VERSION`); die Werkzeuge `request_job` und `propose_plan` gehören zum Agent-Werkzeug-Enum.

### Schema-Änderungen (Schritt 7b)

Die Migration `0008_change_sets.sql` legt `change_sets` an, ergänzt `job_repositories` (PR- und Merge-Felder), `jobs.existing_branch`, `projects` (`merge_order`, `merge_method`, `members_may_merge`) und die Audit-Aktionen. Das Drahtprotokoll stand damals bei Version 6 (heute 7, siehe Schritt 7c).

### CSRF-Schutz

Das Session-Cookie hat `SameSite=Lax`: Browser senden es bei Cross-Site-`POST`/`PUT`/`PATCH`/`DELETE` nicht mit. Zusätzlich verlangt der globale `JsonOnlyGuard` für alle verändernden Methoden `Content-Type: application/json` (sonst `415`). Cross-Site-Formulare können diesen Typ nicht senden, und ein Cross-Origin-`fetch` mit diesem Typ löst einen CORS-Preflight aus, den der Server nie freigibt. `GET` ändert nie Daten. Voraussetzung: kein CORS einschalten und keine Endpunkte ergänzen, die andere Body-Formate akzeptieren (z. B. Formulare oder Datei-Uploads ohne eigenen Schutz).

## Ablage (gemeinsame Dateien eines Projekts)

Jedes Projekt hat eine Ablage: einen Dateispeicher, in den alle Runner des Projekts Dateien legen und aus dem sie Dateien anderer Agents lesen (Werkzeuge `list_files`, `read_file`, `write_file`, siehe `apps/runner-mcp`). Menschen sehen sie im Reiter «Ablage» der Projektseite. Metadaten stehen in `project_files` (ein Pfad je Projekt ist eindeutig, Schreiben ersetzt), die Bytes unter `<ORCA_DATA_DIR>/files/<projectId>/<storageKey>`.

| Endpunkt | Wer | Zweck |
|---|---|---|
| `GET /api/workspaces/:ws/projects/:p/files?prefix=` | Mitglieder | Liste, belegter Platz, Grenzen |
| `PUT /api/workspaces/:ws/projects/:p/files/content?path=` | Mitglieder | Upload; Body = Bytes, `Content-Type: application/octet-stream` und Header `x-orca-upload` (CSRF-Schutz statt «nur JSON») |
| `GET /api/workspaces/:ws/projects/:p/files/:id/content` | Mitglieder | Download; nur Bilder und PDF inline, alles andere als Anhang, immer `nosniff` und Sandbox-CSP |
| `DELETE /api/workspaces/:ws/projects/:p/files/:id` | Mitglieder | Löschen |
| `GET/PUT /api/host/jobs/:jobId/files[/content]` | Host (`x-orca-host-id` + `Authorization: Bearer <Host-Token>`) | Werkzeuge der Agents; nur für laufende Jobs auf einem Runner dieses Hosts |

`FilesService` ist exportiert, damit andere Module (z. B. Anhänge im Chat) Dateien der Ablage nutzen können.

