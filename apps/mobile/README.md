# apps/mobile

Flutter-App für hello-orca (iOS und Android). Sie navigiert Workspaces, Projekte und Chats und nutzt dieselbe API wie die
Webapp. Die App führt keine Runner aus. Verwaltung (Workspaces, Mitglieder, Hosts, Teams) bleibt der Webapp vorbehalten
(FR-MOB-09).

Dies ist kein pnpm-Paket und ist in `pnpm-workspace.yaml` ausgeschlossen.

**Status:** Anforderungen FR-MOB-02 bis FR-MOB-06 und FR-MOB-08 (siehe
[docs/functional-requirements.md](../../docs/functional-requirements.md), Abschnitt 4.16), im Design der Weboberfläche
(Tokens aus `apps/web/src/styles/theme.css`, hell und dunkel nach Geräteeinstellung). Offen: siehe unten.

## Installieren (Android)

Jedes Release hängt `Orca-<version>.apk` an (Workflow `_mobile.yml`, aufgerufen von `release.yml`). Die APK auf dem
Handy öffnen und installieren, beim ersten Start die Server-Adresse eingeben (`https://…` oder im Heimnetz
`http://192.168.…`). Dazu kommt `Orca-<version>-debug.apk`, ein Debug-Build ohne eigenen Signaturschlüssel.

Debug-APK ohne Release: Ein neuer Tag (`git tag v1.2.3 && git push origin v1.2.3`) oder «Run workflow» unter
Actions → Mobile-Check prüft die App und baut `flutter build apk --debug` (Artefakt `hello-orca-debug-apk`, 30 Tage;
gibt es zum Tag ein Release, hängt die APK auch dort). Die GitHub-Actions-Prüfungen laufen nur bei neuen Tags, nicht
bei Pull Requests.

Signatur: Mit den Repository-Secrets `ORCA_ANDROID_KEYSTORE_BASE64` (Keystore als Base64),
`ORCA_ANDROID_KEYSTORE_PASSWORD`, `ORCA_ANDROID_KEY_ALIAS` und `ORCA_ANDROID_KEY_PASSWORD` signiert der Release-Build
mit einem festen Schlüssel; dann installiert sich jede neue Version als Update. Ohne Secrets wird mit einem
Debug-Schlüssel signiert, der sich von Lauf zu Lauf ändert: Vor einem Update die alte App deinstallieren. Lokal liest
`android/app/build.gradle.kts` dieselben Werte aus `android/key.properties` (nicht eingecheckt).

iOS: Das Projekt baut, ist aber nicht im Release; dafür braucht es einen Mac-Runner und ein Apple-Entwicklerkonto.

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

Der Web-Build (`flutter build web --no-web-resources-cdn`) dient für Screenshots und schnelle Tests: Der Server
liefert ihn aus, wenn `WEB_DIST_DIR` auf `apps/mobile/build/web` zeigt. Im Browser hält der Browser das Session-Cookie
selbst (`browserManagedSession` in `orca_api_client.dart`); die App läuft dann nur unter derselben Adresse wie der
Server.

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
    theme.dart                 Farben und Masse aus der Weboberfläche (OrcaColors, hell/dunkel)
    widgets.dart               Logo, Avatar, Pille, @mention-Text, Karte
    home_screen.dart           Übersicht: Workspace und Projekte
    project_chat_screen.dart   Projekt-Chat mit Job-Karten, Plan-Karte und Bildvorschau
    thread_screen.dart         Auftrag: Status, Change Set, Ausgabe und Thread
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
| FR-MOB-05 Chat, Job-Threads, ältere Nachrichten, @mentions, Live-Updates, Bilder, Markdown (Code, Tabellen, Links), Dateien, Fotos senden (Kamera/Galerie) | umgesetzt |
| FR-MOB-06 Job- und Runner-Status (nur lesend), Fortschritt und neueste Antwort an der Job-Karte, Konflikt/Gemergt/Geschlossen, Versuch, Modell, Ausgabe-Schluss | umgesetzt |
| FR-MOB-07 Push-Benachrichtigungen | offen (braucht Firebase bzw. APNs) |
| FR-MOB-08 Freigaben: Plan freigeben oder ablehnen (Plan-Karte im Chat), Change Set "Freigeben und mergen", Antwort auf `ask_human` im Thread | umgesetzt; Plan anpassen nur in der Webapp. Freigabe der Runner-Policy ist serverseitig nicht umgesetzt und entfällt deshalb |
| FR-MOB-09 keine Verwaltung | eingehalten |

## Offen

- iOS-Build ungeprüft (kein Mac in CI); Android baut in CI (`mobile-check.yml`).
- Einladung in der App annehmen (ein neues Konto über den Einladungslink).
- QR-Code scannen (braucht Kamera-Rechte und plattformspezifische Einrichtung).
- Push-Benachrichtigungen (FR-MOB-07).
- Läuft eine Session ab (HTTP 401), meldet sich der Benutzer neu an. Die App erneuert Cookies nicht selbst.
- Die Ausgabe eines Jobs zeigt nur den Schluss (letzte 200 Blöcke).
