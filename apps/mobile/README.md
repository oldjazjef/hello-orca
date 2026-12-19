# apps/mobile

Flutter app for hello-orca (iOS and Android). It navigates workspaces, projects and chats and uses the same API as the
web app. The app does not run runners. Like the web app, it creates projects and edits their settings (teams and agents,
repositories, runners, merge, coordinator, storage, remote work, delete) and the workspace's team templates
(FR-MOB-09). Workspaces, members, hosts, model providers, scheduled jobs and the harness stay with the web app.

This is not a pnpm package and is excluded in `pnpm-workspace.yaml`.

> **Note:** This project is created with the help of AI (Claude by Anthropic). Review code and behavior before relying
> on it.

**Status:** requirements FR-MOB-02 to FR-MOB-06 and FR-MOB-08 (see
[docs/functional-requirements.md](../../docs/functional-requirements.md), section 4.16), in the design of the web UI
(tokens from `apps/web/src/styles/theme.css`, light and dark following the device setting). Open items: see below.

## Install (Android)

Step-by-step guide with screenshots (German): [docs/app-anleitung](../../docs/app-anleitung/README.md).

Every release attaches `Orca-<version>.apk` (workflow `_mobile.yml`, called by `release.yml`). Open the APK on the
phone and install it; on first start enter the server address (`https://…` or, on a home network,
`http://192.168.…`). In addition there is `Orca-<version>-debug.apk`, a debug build without its own signing key.

Package ID: `com.helloeme.helloorca` (until December 2026 `ch.helloeme.orca_mobile`). An installed app with the old
ID is not updated but installed alongside: uninstall the old one first.

Update notice: an APK from the release asks the public GitHub releases API once per app start whether a newer
version exists and then shows a notice with the download on the overview (**Later** hides it until the next version).
Nothing about the user is sent. The release workflow sets `--dart-define=ORCA_APP_VERSION=<version>` and
`ORCA_DISTRIBUTION=apk`; the Google Play build gets `ORCA_DISTRIBUTION=play` and shows no notice, because Play installs
updates itself. Development builds (no version) do not check either.

Debug APK without a release: a new tag (`git tag v1.2.3 && git push origin v1.2.3`) or "Run workflow" under
Actions → Mobile check checks the app and builds `flutter build apk --debug` (artifact `hello-orca-debug-apk`, 3 days;
if a release exists for the tag, the APK is attached there too). The GitHub Actions checks run only on new tags, not
on pull requests.

Signing: with the repository secrets `ORCA_ANDROID_KEYSTORE_BASE64` (keystore as Base64),
`ORCA_ANDROID_KEYSTORE_PASSWORD`, `ORCA_ANDROID_KEY_ALIAS` and `ORCA_ANDROID_KEY_PASSWORD` the release build is signed
with a fixed key; every new version then installs as an update. Without the secrets it is signed with a debug key that
changes from run to run: uninstall the old app before updating. Locally, `android/app/build.gradle.kts` reads the same
values from `android/key.properties` (not checked in).

### Google Play

With the signing secrets every release also carries `Orca-<version>.aab`, and it can upload the app straight to the Play Console (`_mobile.yml`, step "Upload to Google Play"): an app
bundle (`.aab`), signed with the key from the secrets above, which Play uses as the upload key. Without the secret
`ORCA_PLAY_SERVICE_ACCOUNT_JSON` the step is skipped. One-time setup:

1. Create the signing key and the four `ORCA_ANDROID_*` secrets (see above). Keep the `.p12` file safe: it is the
   upload key.
2. Play Console: create the app; the package name is fixed on the first upload: `com.helloeme.helloorca`. Keep
   "Play App Signing" (default).
3. Upload the first bundle by hand (Play does not accept API uploads for a brand-new app): with the signing secrets
   every release carries `Orca-<version>.aab`; upload it under Testing → Internal testing.
4. Google Cloud Console: create a service account in a project, create a JSON key for it, and enable the
   "Google Play Android Developer API". In the Play Console under Users and permissions invite the service account's
   email and give it access to this app (at least "Release to testing tracks").
5. GitHub → Settings → Secrets and variables → Actions: secret `ORCA_PLAY_SERVICE_ACCOUNT_JSON` = the whole JSON
   file. Optional variables: `ORCA_PLAY_TRACK` (`internal`, `alpha`, `beta`, `production`; default `internal`) and
   `ORCA_PLAY_STATUS` (`completed`, or `draft` as long as the app has never been published).

The version code comes from the tag (v1.2.3 → 10203); every upload needs a new tag.

iOS: the project builds but is not part of the release; that needs a Mac runner and an Apple developer account.

## Run

Prerequisite: Flutter (stable channel) with Dart 3.14 or newer.

```bash
cd apps/mobile
flutter pub get
flutter run                 # on a simulator or device
```

On first start the app asks for the address of the instance, e.g. `orca.example.com`, or an invite link
(`https://orca.example.com/invite/<token>`). Then enter email and password. Several instances can be switched through
the menu on the workspace screen.

The app does not accept the invitation itself (see open items): accounts for invitations are created in the web app.

### Check

```bash
dart format --set-exit-if-changed lib test
flutter analyze             # must report no issues
flutter test
```

The web build (`flutter build web --no-web-resources-cdn`) is for screenshots and quick tests: the server serves it
when `WEB_DIST_DIR` points to `apps/mobile/build/web`. In the browser the browser itself keeps the session cookie
(`browserManagedSession` in `orca_api_client.dart`); the app then only works on the same address as the server.

## Languages (i18n)

The app is available in English and German. It follows the device language by default; the user can choose
"System", "English" or "Deutsch" in the language menu (the translate button on the sign-in screen, "Language" in the
account menu). The choice is stored on the device (`LanguagePreferenceRepository`, same secure storage as the
instances). Dates and times follow the active language.

Translations are standard Flutter localization (`flutter_localizations` + `intl`, `generate: true`):

- `l10n.yaml` configures `flutter gen-l10n`.
- `lib/l10n/app_en.arb` is the template: every message with its English text and, for placeholders, an
  `@key` entry with a description and types. `lib/l10n/app_de.arb` contains the German texts under the same keys.
- The Dart classes (`lib/l10n/app_localizations*.dart`) are generated, not checked in. `flutter pub get`,
  `flutter run` and `flutter build` regenerate them; after editing an ARB file run `flutter pub get`
  (or `flutter gen-l10n`) to refresh the IDE.
- Use texts in widgets with `final l10n = AppLocalizations.of(context);` and `l10n.someKey`. Plurals use ICU syntax
  (`{count, plural, =1{…} other{…}}`).
- `test/l10n/arb_files_test.dart` fails if the ARB files do not have identical message keys or if a value is empty.

**Update a translation:** edit the text in `lib/l10n/app_de.arb` (or `app_en.arb`), keep the placeholders, run
`flutter test`.

**Add a message:** add the key to `app_en.arb` (with `@key` metadata for placeholders) and the same key to
`app_de.arb`, then use it through `AppLocalizations`.

**Add a language:** copy `app_en.arb` to `app_<code>.arb` (and translate it), then add `Locale('<code>')` to
`supportedAppLocales` in `lib/src/session/language_preference.dart` and a language entry in
`lib/src/ui/language_sheet.dart`.

Messages produced by the app itself outside widgets are language neutral: errors carry an `OrcaErrorCode`
(`lib/src/core/errors.dart`) and the UI turns it into text with `localizedErrorText`; address input errors are
`InstanceAddressError`; validators take an `AppLocalizations`. Error messages sent by the server are shown as they are.

## Type safety

The project rule is: TypeScript wherever possible, always strictly typed. The Dart equivalent:

- `analysis_options.yaml`: `strict-casts`, `strict-inference`, `strict-raw-types`, plus `flutter_lints` and stricter
  rules (among others `avoid_dynamic_calls`, `unawaited_futures`, `avoid_catches_without_on_clauses`).
  `very_good_analysis` was evaluated but mostly produces style findings (line length, documentation requirements) and
  was therefore not adopted.
- `dynamic` does not occur in app code. The boundary to JSON is `decodeJsonText` in `lib/src/core/wire.dart`; every
  model in `lib/src/api/models/` reads its response in a `fromJson` using Dart 3 patterns, e.g.
  `{'id': String id, ...} when isUuid(id) => ...`. If a response does not match, `ApiFormatException` is thrown.
  Unknown enum values are a format error as well.
- Field names match the Zod schemas in `packages/protocol/src/**` (auth, workspaces, chat, jobs, realtime, plans,
  change sets, host API for runners).

## Architecture

```
lib/
  main.dart                    Entry point; secure storage, HTTP client, AppState
  l10n/                        ARB files (translations); generated Dart classes are not checked in
  src/app.dart                 Root: sign-in, workspaces or notice depending on state; locale and delegates
  src/core/                    Error types (ApiFormatException, ApiHttpException, ...) and wire helpers
  src/api/
    orca_api_client.dart       HTTP client of the API (cookie, content type, error mapping)
    session_cookie.dart        Reading orca_session from Set-Cookie
    models/                    Models, mirrored from packages/protocol
  src/realtime/
    project_stream.dart        WebSocket /api/projects/stream: subscription, reconnect with backoff, resubscribe
    live_connection*.dart      Platform connection (native with cookie and origin headers; web without custom headers)
  src/session/
    app_state.dart             Sign-in state, active instance, switching, sign-out, chosen language
    instance_catalog.dart      Saved instances and cookies (one encrypted key)
    instance_address.dart      Input of the instance address and invite links
    language_preference.dart   Stored language choice and the supported languages
    validators.dart            Form validators (localized messages)
  src/chat/
    chat_controller.dart       Channels (main channel, job threads), cursors, live events
    mentions.dart              @mention detection like protocol/chat.ts and completion
    markdown.dart              Markdown parser for chat texts (blocks, inline parts, code highlighting)
    pending_file.dart          A file (e.g. a photo) that is uploaded with the next message
  src/ui/                      Screens and widgets (texts come from AppLocalizations)
    theme.dart                 Colors and sizes from the web UI (OrcaColors, light/dark)
    widgets.dart               Logo, avatar, pill, @mention text, card
    home_screen.dart           Overview: workspace and projects
    project_chat_screen.dart   Project chat with job cards, plan card and image preview
    thread_screen.dart         Task: status, change set, output and thread
    language_sheet.dart        Language choice (system, English, Deutsch)
    rich_body.dart             Message text with Markdown (code, tables, links, @mentions)
    question_card.dart         Answer card of an agent's question (options and free answer)
    photo_picker.dart          Taking or choosing photos to send
```

State: `ChangeNotifier` with `ListenableBuilder`, without an additional state library.

### Demo mode for store reviewers

`lib/src/demo/`: signing in with the review login (`ReviewAccess`, compiled in from `--dart-define=ORCA_REVIEW_EMAIL`
and `ORCA_REVIEW_PASSWORD`, compared in constant time) starts `AppState.signInDemo()`. `DemoBackend` is an
`http.BaseClient` that answers the server API from memory in the same JSON shapes, and its `connect` replaces the
WebSocket (`AppState.liveConnector`), so all screens run unchanged. Nothing is stored and no network is used. New
endpoints the app calls need a matching `case` in `DemoBackend.send`, otherwise the demo answers 404. Store setup:
[docs/store-listing.md](../../docs/store-listing.md#review-login-demo-mode).

Try it locally: `flutter run --dart-define=ORCA_REVIEW_EMAIL=review@example.org --dart-define=ORCA_REVIEW_PASSWORD=secret`.

### Session and instances

- The server sets the cookie `orca_session` (httpOnly). The app reads it from `Set-Cookie` of the sign-in and sends it
  as a `Cookie` header. The cookie is stored in `flutter_secure_storage` (keychain or Android Keystore).
- Every mutating request sends `Content-Type: application/json`, even without a body. The server's `JsonOnlyGuard`
  requires that for POST, PUT, PATCH and DELETE.
- Several instances: each has its own cookie. If the session of an instance has expired (HTTP 401), only its cookie is
  discarded. If the instance is not reachable, the session is kept and the app shows a notice.

### Realtime

- Connection to `wss://<instance>/api/projects/stream`. On upgrade the server checks the session and the origin. The app
  sends the origin of the instance (e.g. `https://orca.example.com`). The server accepts it because it equals the Host
  header. **No server change is needed** for this: `isAllowedOrigin` in `apps/server/src/realtime/origin.ts` allows
  missing origins and origins equal to the Host header anyway.
- After a drop the client waits 1, 2, 4, 8, 16 and then at most 30 seconds. After every connect each project is
  subscribed again. Loaded channels are reloaded after reconnecting so that no gap remains. Unreadable messages are
  discarded.

## Feature status

| Requirement | Status |
|---|---|
| FR-MOB-02 Instance, invite link, sign-in, several instances | implemented (the invite link yields instance and token; accepting it in the app is open) |
| FR-MOB-03 Workspaces | implemented |
| FR-MOB-04 Projects | implemented (archived projects are hidden) |
| FR-MOB-05 Chat, job threads, older messages, @mentions, live updates, images, Markdown (code, tables, links), files, sending photos (camera/gallery) | implemented |
| FR-MOB-06 Job and runner status (read-only), progress and latest reply on the job card, conflict/merged/closed, attempt, model, output tail | implemented |
| FR-MOB-07 Push notifications | open (needs Firebase or APNs) |
| FR-MOB-08 Approvals: approve or reject a plan (plan card in the chat), change set "Approve and merge", reply to `ask_human` in the thread | implemented; editing a plan only in the web app. Approving the runner policy is not implemented on the server and is therefore dropped |
| FR-MOB-09 Projects and their settings like the web app | implemented: new project; project settings (teams and agents, repositories, runners, merge, coordinator, storage, remote work off, delete); team templates. Workspaces, members, hosts, model providers, scheduled jobs and harness only in the web app |

## Open

- iOS build unverified (no Mac in CI); Android builds in CI (`mobile-check.yml`).
- Accepting an invitation in the app (a new account through the invite link).
- Scanning a QR code (needs camera permissions and platform-specific setup).
- Push notifications (FR-MOB-07).
- When a session expires (HTTP 401) the user signs in again. The app does not renew cookies itself.
- The output of a job shows only the tail (last 200 blocks).

## Notifications (Android)

The app can notify about things that wait on you (question, login, plan, change-set approval, merge conflict) and about
finished work. There is no Firebase and no push service: the app asks the server for `chat-activity` itself, about
every minute while the process lives and through a WorkManager task (`lib/src/notifications/`, Android's minimum
interval is 15 minutes) when it does not. Settings (events, muted projects) are per device, off until turned on in the
menu → Notifications. Tapping a notification opens the project chat. A push channel (UnifiedPush/ntfy) would be the
next step for instant delivery without Google.
