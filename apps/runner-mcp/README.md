# @orca/runner-mcp

hello-orca-MCP-Server im Runner-Container: Er stellt Claude Code die Werkzeuge bereit, mit denen ein Agent in den hello-orca-Chat schreibt, einen Menschen fragt und den Chatverlauf liest (FR-MCP-01 bis 05). Der Server spricht MCP über **stdio** und leitet jeden Werkzeugaufruf über einen **Unix-Socket** an den Host weiter; der Host gibt ihn an den Server weiter. Node 22, ESM, TypeScript strict, Zod für alle Nachrichten.

Nicht enthalten (noch offen): `report_artifact` (FR-MCP-06). Die Koordinator-Werkzeuge `request_job` und `propose_plan` (Schritt 7c) sind dabei.

## Werkzeuge

| Werkzeug | Eingabe | Ergebnis |
|---|---|---|
| `post_message` | `text` | Nachricht im Thread des Jobs (Zwischenstände, Ergebnisse) |
| `ask_human` | `question`, optional `mention`, `options` (2–4 × `label`, `description`), `recommended` | stellt die Frage im Thread und im Hauptchat und wartet, bis ein Mensch an einer der beiden Stellen antwortet (Option wählen und/oder frei schreiben); die Antwort kommt als Ergebnis zurück |
| `read_messages` | `scope` (`thread` oder `main`), optional `limit` (Standard 20, höchstens 100), `before` (Cursor für ältere Seiten), `mentionsMe` (nur Erwähnungen des Agenten) | Nachrichten und `nextCursor` |
| `post_image` | `path` (absolut oder relativ zum Arbeitsverzeichnis), optional `caption` | zeigt ein Bild (PNG, JPEG, GIF, WebP, höchstens 4 MB) im Thread; der Typ wird an den Magic Bytes erkannt, andere Dateien werden abgelehnt |
| `request_job` | `target` (Handle ohne @), `instruction`, optional `repositories` (Aliasse), `dependsOnCurrent` (Standard `false`) | stellt einen Auftrag an ein anderes Team oder einen anderen Agent des Projekts; Ergebnis mit Job-Nummer und Id (FR-MCP-04) |
| `propose_plan` | `summary`, `tasks` (je `key`, `target`, `instruction`, optional `repositories` und `dependsOn`) | legt einen Plan mit Teilaufgaben und Abhängigkeiten vor; Zyklen und doppelte Schlüssel werden abgelehnt (FR-KOOR-03) |
| `list_files` | optional `prefix` (z. B. `entwuerfe/`) | Dateien der Ablage des Projekts (Pfad, Grösse, Typ, wer zuletzt geschrieben hat) |
| `read_file` | `path`, optional `target` (Ziel im Container, Standard `/tmp/orca-ablage/<path>`) | holt eine Datei der Ablage in den Container |
| `write_file` | `path` (Pfad in der Ablage), `source` (Datei im Container, absolut oder relativ zum Arbeitsverzeichnis) | legt die Datei in der Ablage ab; ein bestehender Pfad wird ersetzt |

Claude sieht die Werkzeuge als `mcp__orca__post_message`, `mcp__orca__post_image`, `mcp__orca__ask_human`, `mcp__orca__read_messages`, `mcp__orca__request_job`, `mcp__orca__propose_plan`, `mcp__orca__list_files`, `mcp__orca__read_file` und `mcp__orca__write_file`. Der Host erlaubt genau diese Werkzeuge per `--allowedTools` und startet den Server mit `--strict-mcp-config`, sodass keine weiteren MCP-Server dazukommen.

Fehler des Servers oder Ablehnungen durch hello-orca kommen als Werkzeugergebnis mit `isError` und einer deutschen Meldung für Claude zurück, zum Beispiel «Der hello-orca-Host ist nicht erreichbar. Der Werkzeugaufruf wurde nicht ausgeführt.» oder bei einer zweiten offenen Frage im selben Job eine Meldung, dass schon eine Frage auf Antwort wartet. `request_job` und `propose_plan` prüft der Server: Nur der Koordinator darf einen Plan vorlegen, und ein Job darf höchstens 10 Aufträge stellen (Tiefe höchstens 3); Verstösse kommen als deutsche Meldung zurück.

### Ablage

Die Ablage ist ein gemeinsamer Dateispeicher je Projekt auf dem hello-orca-Server: Alle Agents des Projekts (auch auf verschiedenen Hosts) und die Menschen (Reiter «Ablage» im Projekt) sehen dieselben Dateien. Die Bytes gehen nicht durch den Socket. Der MCP-Server kopiert die Datei in den Bereitstellungsordner `ORCA_MCP_FILES_DIR` (`/orca/files`, ein eigener Bind-Mount des Hosts je Runner) und schickt über den Socket nur den zufälligen Namen. Der Host lädt sie per HTTP mit seinem Host-Token hoch (`PUT /api/host/jobs/:jobId/files/content?path=…`) bzw. legt eine gelesene Datei dort ab; der MCP-Server kopiert sie ans Ziel. Der Host öffnet bereitgelegte Dateien ohne Symlinks zu folgen. Runner, die vor dieser Version gestartet wurden, haben den Mount nicht; die Werkzeuge melden dann, dass der Runner neu gestartet werden muss.

## Start

Der Host setzt die Umgebungsvariable `ORCA_MCP_SOCKET` auf den Socket des Jobs im Container (`/orca/jobs/<zufällig>/agent.sock`), `ORCA_MCP_FILES_DIR` auf den Bereitstellungsordner der Ablage und startet den Server über die von ihm geschriebene `mcp.json`:

```bash
ORCA_MCP_SOCKET=/orca/jobs/<token>/agent.sock node /opt/orca/runner-mcp/dist/index.js
```

Fehlt `ORCA_MCP_SOCKET`, beendet sich der Prozess mit Code 2 und einer Meldung auf stderr. stdout gehört ausschliesslich dem MCP-Protokoll; Meldungen gehen nach stderr.

Das Image baut den Server in der Build-Stufe von `images/runner/Dockerfile` (`pnpm deploy --prod` nach `/opt/orca/runner-mcp`). Der Pfad dorthin steht in `apps/host/src/job-plan.ts` (`ORCA_MCP_ENTRY`).

## Socket-Protokoll

Der Socket nimmt JSON-Zeilen entgegen. Der Client schickt `AgentSocketRequest` (`requestId`, `call{tool, input}`) und bekommt eine `AgentSocketResponse` (`requestId`, `outcome`) mit derselben `requestId` zurück. Die Schemas stehen in `packages/protocol/src/agent.ts`. Die `requestId` erzeugt der Client je Aufruf neu. Sendet der Host eine offene Anfrage erneut (etwa nach einem Verbindungsabbruch zwischen Host und Server), nutzt der Server das gespeicherte Ergebnis, sodass nichts doppelt im Chat steht.

Bricht die Verbindung zum Host ab, bevor eine Antwort kommt, meldet der Client einen Fehler. Einen eigenen Zeitlimit-Timer im Client gibt es nicht: Wartet ein Aufruf auf die Antwort eines Menschen, begrenzt der Lauf der Zeit (Watchdog des Servers) und die Werkzeug-Zeitgrenze der CLI `MCP_TOOL_TIMEOUT` (eine Stunde, siehe `apps/host`) das Warten.

## Prüfung

| Skript | Beschreibung |
|---|---|
| `build` | baut `@orca/protocol` und kompiliert nach `dist/` |
| `typecheck`, `lint` | `tsc --noEmit`, ESLint (`strictTypeChecked`) |
| `test` | baut zuerst (der Stdio-Test startet `dist/index.js`) und führt Vitest aus: Socket-Client gegen einen Fake-Host, Werkzeuge und Schemas über ein In-Memory-Transport, Start über stdio mit der MCP-SDK-Client-Bibliothek |

## Aufbau

```
src/
├── index.ts          Einstieg (Shebang, ORCA_MCP_SOCKET prüfen, stdio)
├── server.ts         MCP-Server: die drei Werkzeuge, Schemas, Umwandlung der Ergebnisse
└── socket-client.ts  Unix-Socket: JSON-Zeilen, Zuordnung nach requestId, Fehlermeldungen
test/
├── fake-host.ts      Fake-Host auf einem Unix-Socket für die Tests
├── socket-client.test.ts
├── server.test.ts
└── stdio.test.ts
```
