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

Before submitting, fill in the contact in `site/src/config.ts` (`legal`): the pages show yellow placeholders until then.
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
- **Review access (both):** reviewers need a reachable demo server and a test account (Play: "App access",
  App Store: "Sign-in required" with demo credentials).
