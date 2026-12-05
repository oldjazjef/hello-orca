# @orca/web

Angular-Frontend von Orca (Angular 22, Standalone-Komponenten, zoneless mit Signals, Builder `@angular/build:application`). Der Build wird vom Server (`apps/server`) ausgeliefert.

## Stand

Setup-Assistent, Anmeldung, Workspaces, Projekte und Einladungen:

- **Routen:** `/setup` (Einrichtung, nur solange offen), `/login`, `/` (Startseite mit Name des Benutzers, Workspaces, Abmelden und «Überall abmelden», Systemstatus). Funktionale Guards in `src/app/auth/guards.ts`: Einrichtung offen -> `/setup`, nicht angemeldet -> `/login`, sonst Startseite. Der `AuthState` fragt dafür `GET /api/setup/status` und `GET /api/auth/me` ab.
- **Workspaces:** Der Workspace-Wechsler in der Kopfzeile (`WorkspaceState`) listet alle Workspaces des Benutzers (FR-WS-05). Die Startseite verlinkt sie und erstellt neue. `/w/:workspaceId` zeigt Projekte und das Formular für neue Projekte, `/w/:workspaceId/members` Mitglieder (Rolle ändern, entfernen) und Einladungen (Link erstellen, einmalig anzeigen und kopieren, Liste, widerrufen); die Verwaltung sehen nur Owner und Admins. `/w/:workspaceId/p/:projectId` zeigt ein Projekt mit seinen Repositories (hinzufügen mit Alias, URL und Default-Branch, entfernen). Die Formulare prüfen mit denselben Zod-Schemas wie der Server.
- **Einladungsseite:** `/invite/:token` ist bewusst ohne Guard erreichbar. Sie zeigt Instanz und Workspace und je nach Session «Beitreten» oder ein Registrierungsformular (Name, E-Mail, Passwort). Ungültige Links (`404`) und nicht mehr gültige (`410`) bekommen eine eigene Meldung. «Anmelden» führt mit `?returnUrl=/invite/<token>` zur Anmeldung und danach zurück (nur Einladungsadressen sind als Ziel erlaubt).
- **401 überall:** `unauthorizedInterceptor` leitet bei abgelaufener oder beendeter Session zu `/login` (ausser bei Login, `/api/auth/me` und Setup, die selbst reagieren).
- **Setup-Assistent:** vier Schritte (Instanz, Admin-Konto, Adresse bestätigen mit dem aktuellen Origin als Vorgabe, erster Workspace) als typisierte Reactive Forms. Die Validierung nutzt über `zodValidator` direkt die Schemas aus `@orca/protocol` und ist damit identisch zum Server.
- **ApiClient:** parst jede Antwort mit dem Zod-Schema aus `@orca/protocol`. Verändernde Anfragen senden immer einen JSON-Body. Cookies gehen same-origin automatisch mit.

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
