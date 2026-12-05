# @orca/web

Angular-Frontend von Orca (Angular 22, Standalone-Komponenten, zoneless mit Signals, Builder `@angular/build:application`). Der Build wird vom Server (`apps/server`) ausgeliefert.

## Stand

Grundgerüst mit App-Shell (Header «Orca»), Startseite und Systemstatus. Der `ApiClient` ruft `GET /api/health` auf und validiert die Antwort zur Laufzeit mit dem Zod-Schema `HealthResponse` aus `@orca/protocol`.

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
