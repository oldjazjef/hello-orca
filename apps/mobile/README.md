# apps/mobile

Flutter-App für Orca (iOS und Android). Sie navigiert Workspaces, Projekte und Chats und nutzt dieselbe API wie die
Webapp. Die App führt keine Runner aus. Verwaltung (Workspaces, Mitglieder, Hosts, Teams) bleibt der Webapp vorbehalten
(FR-MOB-09).

Dies ist kein pnpm-Paket und ist in `pnpm-workspace.yaml` ausgeschlossen.

**Status:** Erster lauffähiger Stand der Anforderungen FR-MOB-02 bis FR-MOB-06 und FR-MOB-08 (siehe
[docs/functional-requirements.md](../../docs/functional-requirements.md), Abschnitt 4.16). Offen: siehe unten.

## Starten

Voraussetzung: Flutter (stabiler Kanal) mit Dart 3.14 oder neuer.

```bash
cd apps/mobile
flutter pub get
flutter run                 # auf Simulator oder Gerät
```

Die App fragt beim ersten Start die Adresse der Instanz ab, z. B. `orca.example.com`, oder einen Einladungslink
(`https://orca.example.com/invite/<token>`). Danach E-Mail und Passwort eingeben. Mehrere Instanzen lassen sich über
das Menü im Workspace-Bildschirm wechseln.

Die Einladung selbst nimmt die App nicht an (siehe offen): Konten für Einladungen legt man in der Webapp an.

### Prüfen

```bash
dart format --set-exit-if-changed .
flutter analyze             # muss ohne Befunde sein
flutter test
```

Eine Kompilierprüfung für das Web genügt zum Testen der Plattformtrennung: `flutter build web` (das Web ist kein
Zielplattform, siehe unten).

## Typsicherheit

Die Regel des Projekts lautet: TypeScript wo möglich, immer strikt typsicher. Das Dart-Äquivalent:

- `analysis_options.yaml`: `strict-casts`, `strict-inference`, `strict-raw-types`, dazu `flutter_lints` und
  verschärfte Regeln (u. a. `avoid_dynamic_calls`, `unawaited_futures`, `avoid_catches_without_on_clauses`).
  `very_good_analysis` wurde geprüft, erzeugt aber vor allem Stil-Befunde (Zeilenlänge, Dokumentationspflicht) und
  wurde deshalb nicht übernommen.
- `dynamic` kommt im App-Code nicht vor. Die Grenze zum JSON bildet `decodeJsonText` in
  `lib/src/core/wire.dart`; Jedes Modell in `lib/src/api/models/` liest seine Antwort in einem `fromJson` mit
  Dart-3-Mustern, z. B. `{'id': String id, ...} when isUuid(id) => ...`. Passt eine Antwort nicht, wirft das
  `ApiFormatException`. Unbekannte Enum-Werte sind ebenfalls ein Formfehler.
- Die Feldnamen entsprechen den Zod-Schemas in `packages/protocol/src/**` (Auth, Workspaces, Chat, Jobs, Realtime,
  Pläne, Change Sets, Host-API für Runner).

## Architektur

```
lib/
  main.dart                    Einstieg; Secure Storage, HTTP-Client, AppState
  src/app.dart                 Wurzel: Anmeldung, Workspaces oder Hinweis je Zustand
  src/core/                    Fehlertypen (ApiFormatException, ApiHttpException, ...) und Wire-Hilfen
  src/api/
    orca_api_client.dart       HTTP-Client der API (Cookie, Content-Type, Fehlerabbildung)
    session_cookie.dart        Lesen von orca_session aus Set-Cookie
    models/                    Modelle, gespiegelt von packages/protocol
  src/realtime/
    project_stream.dart        WebSocket /api/projects/stream: Abo, Wiederverbinden mit Backoff, erneutes Abo
    live_connection*.dart      Plattform-Verbindung (nativ mit Cookie- und Origin-Header; Web ohne eigene Header)
  src/session/
    app_state.dart             Anmeldezustand, aktive Instanz, Wechsel, Abmelden
    instance_catalog.dart      Gespeicherte Instanzen und Cookies (ein verschlüsselter Schlüssel)
    instance_address.dart      Eingabe der Instanzadresse und Einladungslinks
  src/chat/
    chat_controller.dart       Kanäle (Hauptkanal, Job-Threads), Cursor, Live-Ereignisse
    mentions.dart             @mention-Erkennung wie protocol/chat.ts und Vervollständigung
  src/ui/                      Bildschirme und Widgets (Deutsch, Schweizer Schreibweise, kein ß)
```

Zustand: `ChangeNotifier` mit `ListenableBuilder`, ohne zusätzliche State-Bibliothek.

### Session und Instanzen

- Der Server setzt das Cookie `orca_session` (httpOnly). Die App liest es aus `Set-Cookie` der Anmeldung und sendet
  es als `Cookie`-Header. Das Cookie liegt in `flutter_secure_storage` (Schlüsselbund bzw. Android Keystore).
- Jede verändernde Anfrage sendet `Content-Type: application/json`, auch ohne Body. Der `JsonOnlyGuard` des Servers
  verlangt das bei POST, PUT, PATCH und DELETE.
- Mehrere Instanzen: Jede hat ihr eigenes Cookie. Ist die Session einer Instanz abgelaufen (HTTP 401), wird nur deren
  Cookie verworfen. Ist die Instanz nicht erreichbar, bleibt die Session erhalten und die App zeigt einen Hinweis.

### Echtzeit

- Verbindung zu `wss://<instanz>/api/projects/stream`. Der Server prüft beim Upgrade die Session und den Origin.
  Die App sendet den Origin der Instanz (z. B. `https://orca.example.com`). Der Server akzeptiert ihn, weil er dem
  Host-Header entspricht. Dafür ist **keine Serveränderung nötig**: `isAllowedOrigin` in
  `apps/server/src/realtime/origin.ts` lässt ohnehin fehlende Origins und Origins gleich dem Host-Header zu.
- Nach einem Abbruch wartet der Client 1, 2, 4, 8, 16 und dann höchstens 30 Sekunden. Nach jedem Verbindungsaufbau
  wird jedes Projekt erneut abonniert. Geladene Kanäle werden nach dem Wiederverbinden nachgeladen, damit keine Lücke
  bleibt. Nicht lesbare Nachrichten werden verworfen.

## Stand der Funktionen

| Anforderung | Stand |
|---|---|
| FR-MOB-02 Instanz, Einladungslink, Anmeldung, mehrere Instanzen | umgesetzt (Einladungslink liefert Instanz und Token; Annahme in der App offen) |
| FR-MOB-03 Workspaces | umgesetzt |
| FR-MOB-04 Projekte | umgesetzt (archivierte Projekte werden ausgeblendet) |
| FR-MOB-05 Chat, Job-Threads, ältere Nachrichten, @mentions, Live-Updates | umgesetzt |
| FR-MOB-06 Job- und Runner-Status (nur lesend), Ausgabe-Schluss | umgesetzt |
| FR-MOB-07 Push-Benachrichtigungen | offen (braucht Firebase bzw. APNs) |
| FR-MOB-08 Freigaben: Plan freigeben oder ablehnen, Change Set "Freigeben und mergen", Antwort auf `ask_human` im Thread | umgesetzt. Freigabe der Runner-Policy ist serverseitig nicht umgesetzt und entfällt deshalb |
| FR-MOB-09 keine Verwaltung | eingehalten |

## Offen

- **Keine Kompilierung für iOS und Android geprüft.** Im Entwicklungscontainer ist kein Android SDK und kein Xcode
  vorhanden. Geprüft sind Analyse, Tests und `flutter build web` (Kompilierprüfung, kein Zielsystem).
- Einladung in der App annehmen (ein neues Konto über den Einladungslink).
- QR-Code scannen (braucht Kamera-Rechte und plattformspezifische Einrichtung).
- Push-Benachrichtigungen (FR-MOB-07).
- Läuft eine Session ab (HTTP 401), meldet sich der Benutzer neu an. Die App erneuert Cookies nicht selbst.
- Die Ausgabe eines Jobs zeigt nur den Schluss (letzte 200 Blöcke).
