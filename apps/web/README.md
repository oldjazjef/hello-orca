# @orca/web

Angular-Frontend von hello-orca (Angular 22, Standalone-Komponenten, zoneless mit Signals, Builder `@angular/build:application`). Der Build wird vom Server (`apps/server`) ausgeliefert.

## Stand

Setup-Assistent, Anmeldung, Workspaces, Projekte und Einladungen:

- **Routen:** `/setup` (Einrichtung, nur solange offen), `/login`, `/` (Startseite mit Name des Benutzers, Workspaces, Abmelden und «Überall abmelden», Systemstatus). Funktionale Guards in `src/app/auth/guards.ts`: Einrichtung offen -> `/setup`, nicht angemeldet -> `/login`, sonst Startseite. Der `AuthState` fragt dafür `GET /api/setup/status` und `GET /api/auth/me` ab.
- **Workspaces:** Der Workspace-Wechsler in der Kopfzeile (`WorkspaceState`) listet alle Workspaces des Benutzers (FR-WS-05). Die Startseite verlinkt sie und erstellt neue. `/w/:workspaceId` zeigt Projekte und das Formular für neue Projekte, `/w/:workspaceId/members` Mitglieder (Rolle ändern, entfernen) und Einladungen (Link erstellen, einmalig anzeigen und kopieren, Liste, widerrufen); die Verwaltung sehen nur Owner und Admins. `/w/:workspaceId/p/:projectId` zeigt ein Projekt mit seinen Repositories (hinzufügen mit Alias, URL und Default-Branch, entfernen). Die Formulare prüfen mit denselben Zod-Schemas wie der Server.
- **Einladungsseite:** `/invite/:token` ist bewusst ohne Guard erreichbar. Sie zeigt Instanz und Workspace und je nach Session «Beitreten» oder ein Registrierungsformular (Name, E-Mail, Passwort). Ungültige Links (`404`) und nicht mehr gültige (`410`) bekommen eine eigene Meldung. «Anmelden» führt mit `?returnUrl=/invite/<token>` zur Anmeldung und danach zurück (nur Einladungsadressen sind als Ziel erlaubt).
- **401 überall:** `unauthorizedInterceptor` leitet bei abgelaufener oder beendeter Session zu `/login` (ausser bei Login, `/api/auth/me` und Setup, die selbst reagieren).
- **Setup-Assistent:** vier Schritte (Instanz, Admin-Konto, Adresse bestätigen mit dem aktuellen Origin als Vorgabe, erster Workspace) als typisierte Reactive Forms. Die Validierung nutzt über `zodValidator` direkt die Schemas aus `@orca/protocol` und ist damit identisch zum Server.
- **ApiClient:** parst jede Antwort mit dem Zod-Schema aus `@orca/protocol`. Verändernde Anfragen senden immer einen JSON-Body. Cookies gehen same-origin automatisch mit.
- **Tests (Auswahl):** Mention-Autocomplete und Parsing (`mention-autocomplete.spec.ts`), Composer-Tastatur (`chat-composer.spec.ts`), `ProjectStream` mit Fake-WebSocket (Parsing, Reconnect mit erneutem Abonnieren, Backoff, Freigabe) (`project-stream.spec.ts`), Zustände des Thread-Panels: wartend mit Grund, laufend, abgebrochen, 403-Meldung, «Erneut versuchen» nur bei fehlgeschlagenen und abgebrochenen Jobs, Change Set mit Links (`thread-panel.spec.ts`), Ausgabe-Store mit Dedupe nach `seq` und Nachladen (`job-output.spec.ts`), Change Set (`change-set.spec.ts`), Validierung von Team und Agents einschliesslich Berechtigungen und Befehlsfeld (`team-form.spec.ts`). Fake-Sockets stellt `realtime/stream-test-helpers.ts` bereit.

- **Projekt-Chat (FR-CHAT-01..04):** `/w/:workspaceId/p/:projectId` zeigt den Hauptkanal (`src/app/chat/project-chat.ts`). Nachrichten sind nach Typ gestaltet: Menschen, Agents (mit Kennzeichnung), Auftragsstatus und Systemhinweise. «Ältere laden» holt weitere Nachrichten per Cursor. Der Composer sendet mit Enter, Shift+Enter macht eine neue Zeile, und `@` schlägt Mitglieder, Teams und Agents vor (`mention-autocomplete.ts`, Vorschläge aus `mention-candidates`). Nachrichten, die einen Auftrag gestartet haben, zeigen einen Chip `#Nummer · Status`; er öffnet das Thread-Panel (`thread-panel.ts`) mit Status, Warteschlangengrund (FR-JOB-04), Branch, Agent, Host und Runner-Besitzer (FR-JOB-11), Nachrichten des Threads und «Abbrechen» (FR-JOB-08). Der Server prüft die Berechtigung; eine Ablehnung zeigt seine Meldung. Der Zustand liegt in `ChatStore`, der pro Ansicht bereitgestellt wird.
- **Teams (FR-TEAM-01..03):** Auf der Projektseite listet «Teams» die Teams mit ihren Agents, instanziiert eine Vorlage und passt Team und Agents an. Unter «Workspace» verwalten Owner und Admins die Vorlagen. Beide nutzen dieselben Komponenten: `TeamEditor` (Team-Felder) und `AgentsEditor` (Handle, Rolle, Capability, erlaubte Repositories, Berechtigung). Die Prüfung läuft über `buildTeamInput` mit dem `TeamInput`-Schema aus `@orca/protocol`.
- **Berechtigung je Agent (Schritt 7a):** Die Auswahl «Berechtigung» bietet die vier Modi mit den Bezeichnungen «Nur lesen», «Dateien ändern», «Dateien ändern und freigegebene Befehle ausführen» und «Alles erlaubt (nur in isolierten Runnern empfohlen)», darunter je eine kurze Erklärung (`PERMISSION_MODE_OPTIONS` in `team-form.ts`). Im Modus «Dateien ändern und freigegebene Befehle ausführen» erscheint ein Textfeld für die Befehle, eine Zeile je Befehl; ungültige Zeilen werden am Feld gemeldet. Die Oberfläche kennt die Rolle des Benutzers in diesem Formular nicht: «Alles erlaubt» ist immer wählbar, und der Server lehnt es für Mitglieder mit 403 ab. Für Codex-Agents ist «Dateien ändern und freigegebene Befehle ausführen» nicht verfügbar (Prüfung durch `TeamInput`).
- **Job-Thread (FR-JOB-06/07/10, FR-MERGE-02):** Der Thread zeigt Status, Grund, Branch, Host und Besitzer wie bisher, dazu die Live-Ausgabe (`src/app/chat/job-output-view.ts`, Monospace, Text normal, Werkzeugaufrufe gedämpft mit Name, Status klein, Fehler rot). `JobOutputStore` lädt die Blöcke seitenweise über `GET .../jobs/:jobId/output` und hängt bei jedem `jobOutput`-Ereignis mit höherem `seq` die fehlenden Blöcke an; bekannte `seq` werden verworfen. Die Ansicht läuft mit, solange der Benutzer unten ist. Der Change Set (`src/app/chat/change-set.ts`) zeigt je Repository Branch, Commits, Link zum PR bzw. Vergleich, «keine Änderungen» oder den Fehler. «Erneut versuchen» erscheint bei fehlgeschlagenen und abgebrochenen Jobs und öffnet den neuen Job. Die Job-Chips im Hauptkanal aktualisieren sich über `jobUpdated`.
- **Change Set und Merge (Schritt 7b):** Der Change Set im Thread (`src/app/chat/change-set.ts`) zeigt je Repository Branch, Merge-Reihenfolge, Zustand des PRs als Badge (offen, gemergt, geschlossen, Konflikt, unbekannt), den Link zum PR bzw. Vergleich und bei fehlendem PR «manuell mergen». Darunter stehen Status, Merge-Methode und Freigeber, die Aktionen «Freigeben und mergen» (nur wenn der Server die Freigabe erlaubt, das Change Set offen und mergebar ist), «Status aktualisieren» (ausser während eines Merges) und «Konflikt von Agent lösen lassen» (nur bei Konflikt). `ChatStore` führt die Aktionen aus und sperrt die Schaltflächen während des Aufrufs. Die Merge-Einstellungen (`src/app/project/merge-settings-section.ts`) zeigt die Projektseite: Owner und Admins bearbeiten Reihenfolge (Aliasse, durch Komma getrennt), Merge-Methode und «Mitglieder dürfen mergen»; für alle anderen ist es ein Lesestand. Die Rolle holt der Abschnitt über `GET /api/workspaces/:id`.
- **Koordinator (Schritt 7c):** Im Thread eines Koordinator-Jobs und im Chat zeigt `PlanCard` (`src/app/chat/plan-card.ts`) den Plan mit Zustand (wartet auf Freigabe, freigegeben, abgelehnt, wird ausgeführt, abgeschlossen, fehlgeschlagen), Teilaufgaben mit Ziel, Abhängigkeiten, Repositories und dem Stand jedes Jobs samt Queue-Grund. «Plan freigeben» und «Ablehnen» erscheinen nur, wenn der Server sie erlaubt (`canApprove`); «Bearbeiten» (`canEdit`) öffnet den Entwurf mit Teilaufgaben entfernen, Ziel und Auftrag ändern. Der Entwurf wird vor dem Senden mit `EditPlanRequest` aus `@orca/protocol` geprüft (Zyklen und leere Pläne werden gemeldet). Die Karte lädt sich neu, wenn der Chat ein Ereignis meldet (`planRefresh`).
- **Umverteilen (FR-KOOR-04):** Im Thread-Panel erscheint bei wartenden Jobs ohne Koordinator-Lauf ein Formular mit Ziel-Handle; `canRetargetJob` (`job-labels.ts`) entscheidet die Sichtbarkeit, `ChatStore.retargetJob` ruft `POST .../jobs/:jobId/retarget` auf.
- **Koordinator-Einstellungen (FR-KOOR-01/03):** `CoordinatorSettingsSection` (`src/app/project/coordinator-settings-section.ts`) auf der Projektseite zeigt Handle und Freigabepflicht; Owner und Admins bearbeiten Freigabepflicht und Prompt (höchstens 30000 Zeichen), Mitglieder sehen den Stand. Die Rolle kommt aus `GET /api/workspaces/:id`.
- **Live-Updates:** `ProjectStream` (`src/app/realtime/project-stream.ts`) hält eine WebSocket-Verbindung zu `/api/projects/stream` (gleicher Ursprung, `ws` oder `wss` je nach Seite). Projekte werden je Ansicht abonniert und freigegeben. Bei Abbruch verbindet er mit exponentiellem Backoff (0,5 s bis 30 s) neu und abonniert alle Projekte erneut. Eingehende Nachrichten werden mit dem Schema `ProjectServerMessage` geprüft; ungültige werden verworfen. Der Runner-Abschnitt übernimmt `runnerUpdated` sofort; die Hostliste wird weiter alle 5 s abgefragt, weil Host-Status nicht gestreamt wird.
- **Bundle:** Die Projektseite wird lazy geladen (eigener Chunk), damit das Initial-Bundle unter dem Budget bleibt (`angular.json`). Stand nach Schritt 7c: rund 873 kB Initial (Warnung ab 900 kB).

## Befehle

```bash
pnpm --filter @orca/web dev        # ng serve auf http://localhost:4200, /api wird an http://localhost:3000 weitergeleitet
pnpm --filter @orca/web build      # Ausgabe: apps/web/dist/web/browser
pnpm --filter @orca/web typecheck
pnpm --filter @orca/web lint
pnpm --filter @orca/web test       # Vitest über @angular/build:unit-test (jsdom)
```

Für `dev` muss der Server (`pnpm --filter @orca/server dev`) mit erreichbarer Datenbank laufen.

## Auslieferung durch den Server

Der Server liefert den Ordner aus `WEB_DIST_DIR` aus (alles ausser `/api/*`, mit SPA-Fallback auf `index.html`). Standard lokal ist `apps/web/dist/web/browser`, im Docker-Image `/app/web`. Fehlt der Ordner, startet der Server trotzdem und warnt nur.

## Strenge Typisierung

- `tsconfig.base.json` mit allen strikten Flags, dazu Angular `strictTemplates`, `strictInjectionParameters` und `strictInputAccessModifiers`.
- Kein `any`, keine Type-Assertions, kein `@ts-ignore` (ESLint `strictTypeChecked`, geprüft mit `pnpm lint`).
- HTTP-Antworten werden mit den Schemas aus `@orca/protocol` geparst, nicht nur typisiert.

## TypeScript-Version

Angular 22 verlangt TypeScript `>=6.0 <6.1`. `@orca/web` nutzt daher TypeScript `~6.0`, die übrigen Pakete bleiben auf `~5.9` (typescript-eslint 8.74 unterstützt beide).
