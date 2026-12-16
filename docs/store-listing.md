# Store listing: URLs and privacy answers

What Google Play and the Apple App Store ask for, and the answers that match the app as built
(`apps/mobile`). Not legal advice; check the forms' current wording when you fill them in.

## URLs (project website, `site/`)

| Store field | URL |
| --- | --- |
| Privacy policy (Play, App Store) | https://oldjazjef.github.io/hello-orca/privacy.html |
| Account deletion (Play: "Delete account URL") | https://oldjazjef.github.io/hello-orca/delete-account.html |
| Support URL (App Store) | https://oldjazjef.github.io/hello-orca/support.html |
| Marketing / website | https://oldjazjef.github.io/hello-orca/ |
| Terms / EULA (App Store, optional) | https://oldjazjef.github.io/hello-orca/terms.html |

The legal contact is in `site/src/config.ts` (`legal`), taken from hello-eme.ch.
Once the store entries exist, set `storeLinks` there too.

## Facts the answers are based on

- The app talks only to the hello-orca server the user enters (self-hosted). The developer receives nothing.
- No analytics, ads, tracking, crash reporting or third-party push in the app (dependencies: `http`,
  `web_socket_channel`, `flutter_secure_storage`, `url_launcher`, `image_picker`, `intl`).
- Stored on the device: server addresses, session cookie (secure storage), language.
- Sent to the user's server: e-mail and password at sign-in; messages, files and photos the user sends.
- Permissions: Android `INTERNET`; iOS camera and photo library, only when the user sends a picture.
- Cleartext HTTP is allowed (home-network servers), so traffic is not guaranteed to be encrypted.
- Accounts are created only in the web app via invite link, not in the mobile app.

## Google Play: Data safety

Google counts data the app sends off the device as "collected", even to a server the user picks. The
conservative answers:

- Does the app collect or share user data? **Yes, collects; does not share.**
- Data types (each: collected, not shared, **required**, purpose **App functionality**, plus **Account management**
  for the account items):
  - Personal info: **Email address**, **Name** (account on the user's server)
  - Messages: **Other in-app messages** (chat)
  - Photos and videos: **Photos** (only when the user sends one)
  - Files and docs: **Files and docs** (attachments)
- Is all user data encrypted in transit? **No** (HTTP allowed for local servers).
- Can users request deletion? **Yes**, with the account deletion URL above.

## Apple App Store: App Privacy

Apple counts data as "collected" only if the developer or its partners can access it. Here the data goes only
to the user's own or their organization's server, so **"Data Not Collected"** fits; if App Review disagrees,
declare the same types as for Play (Contact Info: Email, Name; User Content: Messages, Photos, Other), linked to
the user, not used for tracking. No tracking, so no App Tracking Transparency prompt.

## Other store requirements

- **Account deletion in the app (Apple 5.1.1(v), Play):** both stores expect it when the app lets users
  *create* accounts. The mobile app does not, so the deletion page is enough for now. hello-orca has no
  self-service or admin account deletion yet; the deletion page sends users to their server's admin.
- **Review access (both):** the app has a built-in demo mode for reviewers, so no demo server is needed. See
  [Review login](#review-login-demo-mode) below.

## Review login (demo mode)

Signing in with the review login starts the demo mode: a simulated hello-orca with sample projects, a coordinator plan
waiting for approval, running and finished tasks, a question with answer options, a change set to merge, images and job
output. Everything runs in memory on the device; the app connects to no server and sends nothing. Sending messages,
answering questions, approving plans and merging work and get simulated replies. A banner "Demo mode" stays on top of
every screen; "Leave" (or signing out) ends it and discards the data.

- The login comes from the GitHub Actions secrets `ORCA_REVIEW_EMAIL` and `ORCA_REVIEW_PASSWORD`. The release workflow
  (`_mobile.yml`) passes them to `flutter build` as `--dart-define`; they are never in the repository. Without the
  secrets the demo mode is off. Use a password without commas.
- The values are compiled into the app and can be extracted from the APK. That is harmless: they unlock only the
  simulation on the device, no server and no account.
- The server address field may stay empty; the email ignores case.

**Google Play Console** → App content → App access → "All or some functionality is restricted" → Add instructions:

- Name: `Demo mode`
- Username / email: the value of `ORCA_REVIEW_EMAIL`
- Password: the value of `ORCA_REVIEW_PASSWORD`
- Any other information: "hello-orca connects to the user's own self-hosted server. With this login the app starts a
  built-in demo mode with sample data and needs no server: leave the server address empty, enter the email and
  password, tap Sign in."

**App Store Connect** (when iOS ships) → App Review Information → Sign-in required: the same email and password, with
the same note.

Change the secrets and build a new release to rotate the login; old builds keep the old one.
