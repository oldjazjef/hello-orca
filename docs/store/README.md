# Store listing assets

Graphics and texts for the hello-orca mobile app (`apps/mobile`, package `com.helloeme.helloorca`).
URLs and privacy answers are in [../store-listing.md](../store-listing.md).

## Google Play graphics (`google-play/`)

| File | Play Console field | Size |
| --- | --- | --- |
| `icon-512.png` | App icon | 512 × 512, full bleed (Play rounds the corners itself) |
| `feature-graphic-1024x500.png` | Feature graphic | 1024 × 500 |
| `phone-01-tasks.png` … `phone-06-dark.png` | Phone screenshots, in this order | 1080 × 1920 (9:16) |

All files are PNG without alpha. The screenshots show the Flutter app (web build, 390 × 844 at scale 2.77, English UI)
against a local demo server with made-up data ("Aurora Studio", `example.com` addresses, the repository
`example/weather-app`). No third-party logos, no ratings.

| # | Headline | Subline |
| --- | --- | --- |
| 1 | Give tasks to AI agents | Mention @coder in the project chat. Each task runs on its own branch. |
| 2 | Watch every task live | Progress, output and replies from the agent as they happen. |
| 3 | Merge from anywhere | Every task ends in a pull request you review and merge. |
| 4 | All your projects | Every project with its own chat, teams and agents. |
| 5 | Your own server | hello-orca is self-hosted. Sign in to the server you run. |
| 6 | Light or dark mode | In English or German, following your phone or your choice. |

## Listing texts (English)

**App name** (max. 30): `hello-orca`

**Short description** (max. 80, here 75):

> Steer your self-hosted AI coding agents: give tasks, watch live, merge PRs.

**Full description** (max. 4000):

```
hello-orca is the mobile app for your own hello-orca server: a chat where you hand coding tasks to AI agents, follow their work live and merge the results.

Give tasks to AI agents
Mention an agent or a team in the project chat, for example "@coder fix the login bug". hello-orca creates a task, runs it on one of your own machines and works on its own branch. Without an @, the Coordinator answers and can split larger work into a plan for you to approve.

Watch every task live
Each task has its own thread with status, progress, live output and the agent's replies. You can answer questions from the agent and send follow-ups, files or photos from your phone.

Merge from anywhere
Every finished task ends in a pull request per repository. See the commits and checks, then approve and merge with one tap, or let hello-orca merge on its own after green checks.

All your projects in one place
Switch between your projects, each with its own chat, teams and agents.

Your own server
hello-orca is self-hosted. The app connects only to the server address you enter, for example at home or on your VPS. Accounts are created by invite link in the web app; the mobile app signs in to an existing account.

Light or dark, English or German
The app follows your phone's light or dark theme. The language follows your phone, or you pick it in the menu.

Privacy
The app has no ads, no analytics and no tracking. Your messages, files and sign-in go only to the server you connect to. Privacy policy: https://oldjazjef.github.io/hello-orca/privacy.html

Built with AI
hello-orca is developed almost entirely by AI coding agents (Claude), directed and reviewed by its maintainer.

Note: you need a running hello-orca server and an account on it. Setup guide and server downloads: https://oldjazjef.github.io/hello-orca/
```

**Release notes** (first release, max. 500):

```
First release of hello-orca for Android: project chat with @mentions, live task threads, photos and files in messages, approve and merge pull requests, light and dark mode, English and German.
```

## Re-rendering

The render scripts are not part of the repository. Outline: build `apps/mobile` for the web, serve it with the
server (`WEB_DIST_DIR=apps/mobile/build/web`), seed the demo data, take Playwright screenshots at 390 × 844 with
`deviceScaleFactor: 1080 / 390` and `locale: 'en-US'`, then place them on a 1080 × 1920 canvas with the brand gradient
`#3fc1d6` → `#1572a1` (see `assets/brand/`).
