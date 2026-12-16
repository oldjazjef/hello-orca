# apps/mobile

Flutter app for hello-orca (iOS and Android). It navigates workspaces, projects, and chats and uses the same API as the
web app. The app does not run runners. Administration (workspaces, members, hosts, teams) is reserved for the web app
(FR-MOB-09).

This is not a pnpm package and is excluded in `pnpm-workspace.yaml`.

**Status:** Requirements FR-MOB-02 to FR-MOB-06 and FR-MOB-08 (see
[docs/functional-requirements.md](../../docs/functional-requirements.md), section 4.16), in the web UI's design
(tokens from `apps/web/src/styles/theme.css`, light and dark following the device setting). Open: see below.

## Installing (Android)

Every release attaches `Orca-<version>.apk` (workflow `_mobile.yml`, called by `release.yml`). Open the APK on the
phone and install it; on first start, enter the server address (`https://...` or, on a home network,
`http://192.168.…`). In addition there is `Orca-<version>-debug.apk`, a debug build without its own signing key.

Debug APK without a release: a new tag (`git tag v1.2.3 && git push origin v1.2.3`) or "Run workflow" under
Actions → Mobile check checks the app and builds `flutter build apk --debug` (artifact `hello-orca-debug-apk`, 30 days;
if a release exists for the tag, the APK is attached there too). The GitHub Actions checks run only on new tags, not
on pull requests.

Signing: With the repository secrets `ORCA_ANDROID_KEYSTORE_BASE64` (keystore as Base64),
`ORCA_ANDROID_KEYSTORE_PASSWORD`, `ORCA_ANDROID_KEY_ALIAS`, and `ORCA_ANDROID_KEY_PASSWORD`, the release build signs
with a fixed key; every new version then installs as an update. Without secrets, it signs with a debug key that
changes from run to run: uninstall the old app before updating. Locally, `android/app/build.gradle.kts` reads the same
values from `android/key.properties` (not checked in).

iOS: The project builds but is not part of the release; that requires a Mac runner and an Apple developer account.

## Running

Requirement: Flutter (stable channel) with Dart 3.14 or newer.

```bash
cd apps/mobile
flutter pub get
flutter run                 # on a simulator or device
```

On first start, the app asks for the instance's address, e.g. `orca.example.com`, or an invite link
(`https://orca.example.com/invite/<token>`). Then enter email and password. Multiple instances can be switched via
the menu on the workspace screen.

The app itself does not accept the invitation (see open items): accounts for invitations are created in the web app.

### Checking

```bash
dart format --set-exit-if-changed .
flutter analyze             # must be free of findings
flutter test
```

The web build (`flutter build web --no-web-resources-cdn`) is for screenshots and quick tests: the server serves it
when `WEB_DIST_DIR` points to `apps/mobile/build/web`. In the browser, the browser itself holds the session cookie
(`browserManagedSession` in `orca_api_client.dart`); the app then runs only at the same address as the server.

## Type safety

The project's rule is: TypeScript where possible, always strictly type-safe. The Dart equivalent:

- `analysis_options.yaml`: `strict-casts`, `strict-inference`, `strict-raw-types`, plus `flutter_lints` and
  stricter rules (including `avoid_dynamic_calls`, `unawaited_futures`, `avoid_catches_without_on_clauses`).
  `very_good_analysis` was evaluated but mostly produces style findings (line length, documentation requirement) and
  was therefore not adopted.
- `dynamic` does not appear in app code. The boundary to JSON is `decodeJsonText` in
  `lib/src/core/wire.dart`; every model in `lib/src/api/models/` reads its response in a `fromJson` using
  Dart 3 patterns, e.g. `{'id': String id, ...} when isUuid(id) => ...`. If a response does not match, this throws
  `ApiFormatException`. Unknown enum values are also a format error.
- The field names match the Zod schemas in `packages/protocol/src/**` (auth, workspaces, chat, jobs, realtime,
  plans, change sets, host API for runners).

## Architecture

```
lib/
  main.dart                    Entry point; secure storage, HTTP client, AppState
  src/app.dart                 Root: sign-in, workspaces, or a notice depending on state
  src/core/                    Error types (ApiFormatException, ApiHttpException, ...) and wire helpers
  src/api/
    orca_api_client.dart       The API's HTTP client (cookie, content type, error mapping)
    session_cookie.dart        Reading orca_session from Set-Cookie
    models/                    Models, mirrored from packages/protocol
  src/realtime/
    project_stream.dart        WebSocket /api/projects/stream: subscribe, reconnect with backoff, resubscribe
    live_connection*.dart      Platform connection (native with cookie and Origin headers; web without own headers)
  src/session/
    app_state.dart             Sign-in state, active instance, switching, sign-out
    instance_catalog.dart      Saved instances and cookies (one encrypted key)
    instance_address.dart      Entering the instance address and invite links
  src/chat/
    chat_controller.dart       Channels (main chat, job threads), cursors, live events
    mentions.dart             @mention detection as in protocol/chat.ts, and completion
  src/ui/                      Screens and widgets (English and German)
    theme.dart                 Colors and dimensions from the web UI (OrcaColors, light/dark)
    widgets.dart               Logo, avatar, pill, @mention text, card
    home_screen.dart           Overview: workspace and projects
    project_chat_screen.dart   Project chat with job cards, plan card, and image preview
    thread_screen.dart         Task: status, change set, output, and thread
```

State: `ChangeNotifier` with `ListenableBuilder`, without an additional state library.

### Session and instances

- The server sets the cookie `orca_session` (httpOnly). The app reads it from the sign-in's `Set-Cookie` and sends
  it as a `Cookie` header. The cookie is stored in `flutter_secure_storage` (keychain or Android Keystore).
- Every modifying request sends `Content-Type: application/json`, even without a body. The server's `JsonOnlyGuard`
  requires this for POST, PUT, PATCH, and DELETE.
- Multiple instances: Each has its own cookie. If an instance's session has expired (HTTP 401), only its cookie is
  discarded. If the instance is unreachable, the session is kept and the app shows a notice.

### Realtime

- Connection to `wss://<instance>/api/projects/stream`. On upgrade, the server checks the session and the origin.
  The app sends the instance's origin (e.g. `https://orca.example.com`). The server accepts it because it matches the
  Host header. **No server change is needed** for this: `isAllowedOrigin` in
  `apps/server/src/realtime/origin.ts` allows missing origins and origins equal to the Host header anyway.
- After a drop, the client waits 1, 2, 4, 8, 16, and then at most 30 seconds. After every connect, every project is
  subscribed again. Loaded channels are reloaded after reconnecting so that no gap remains. Unreadable messages are
  discarded.

## Feature status

| Requirement | Status |
|---|---|
| FR-MOB-02 Instance, invite link, sign-in, multiple instances | implemented (the invite link provides instance and token; accepting it in the app is open) |
| FR-MOB-03 Workspaces | implemented |
| FR-MOB-04 Projects | implemented (archived projects are hidden) |
| FR-MOB-05 Chat, job threads, older messages, @mentions, live updates, images, Markdown (code, tables, links), files, sending photos (camera/gallery) | implemented |
| FR-MOB-06 Job and runner status (read-only), progress and latest reply on the job card, conflict/merged/closed, attempt, model, end of output | implemented |
| FR-MOB-07 Push notifications | open (needs Firebase or APNs) |
| FR-MOB-08 Approvals: approve or reject plan (plan card in chat), change set "Approve and merge", answer to `ask_human` in the thread | implemented; editing a plan only in the web app. Approving the runner policy is not implemented server-side and is therefore dropped |
| FR-MOB-09 no administration | complied with |

## Open

- iOS build unverified (no Mac in CI); Android builds in CI (`mobile-check.yml`).
- Accepting an invitation in the app (a new account via the invite link).
- Scanning QR codes (needs camera permissions and platform-specific setup).
- Push notifications (FR-MOB-07).
- If a session expires (HTTP 401), the user signs in again. The app does not renew cookies itself.
- A job's output shows only the end (last 200 blocks).
