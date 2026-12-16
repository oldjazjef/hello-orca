// electron-builder configuration for hello-orca Desktop. Built with `pnpm package:win` or in the
// `_desktop.yml` workflow (Windows, NSIS, x64). The version is passed on the command line as
// `-c.extraMetadata.version=X.Y.Z` (tag without "v"), otherwise the version from package.json applies.
//
// macOS: `pnpm package:mac` or the `mac` job in `_desktop.yml` (macos runner) builds a universal DMG (arm64 + x64).
//
// Updates: Windows installs new releases itself (electron-updater, NSIS); the unsigned macOS app only shows a notice
// with the download, because Squirrel.Mac needs a Developer ID signature (see src/updates.ts).
//
// Code signing is not set up yet: CSC_IDENTITY_AUTO_DISCOVERY=false in the workflow. Later via
// the repository secrets CSC_LINK and CSC_KEY_PASSWORD (see README).
//
// macOS without a Developer ID certificate (no CSC_LINK): the app is signed ad hoc ("-"). Apple silicon refuses to
// run code with no signature at all, and an ad-hoc signature is enough to start the app after confirming the Gatekeeper
// warning once. With CSC_LINK (Developer ID Application certificate) the app is signed properly with the hardened
// runtime; with APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID it is also notarized (see README).

const macSigned = Boolean(process.env.CSC_LINK);

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "ch.orca.desktop",
  productName: "hello-orca",
  copyright: "hello-orca",
  directories: {
    output: "release",
    buildResources: "build",
  },
  files: ["dist/**", "package.json", "!**/*.map", "!dist/server-bundle/**"],
  // Compose files of the local server (docker-compose.yml, .env.example, Caddyfile): located in the package
  // under resources/server; docker cannot read them from the asar, so the app copies them to the user folder.
  // The source is dist/server-bundle (scripts/copy-static.mjs).
  extraResources: [{ from: "dist/server-bundle", to: "server", filter: ["**/*"] }],
  asar: true,
  // Source of the app updates (electron-updater, see src/updates.ts): the GitHub releases of the public repository.
  // electron-builder writes `app-update.yml` into the app and `latest.yml` next to the Windows installer; the workflow
  // `_desktop.yml` attaches `latest.yml` and the blockmap to the release. `--publish never` stays: the workflow uploads.
  publish: [{ provider: "github", owner: "oldjazjef", repo: "hello-orca", releaseType: "release" }],
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    icon: "build/icon.ico",
  },
  mac: {
    target: [{ target: "dmg", arch: ["universal"] }],
    // electron-builder converts the 512x512 PNG into an .icns file.
    icon: "build/icon.png",
    category: "public.app-category.developer-tools",
    minimumSystemVersion: "12.0",
    // undefined: find the Developer ID certificate from CSC_LINK; "-": ad-hoc signature.
    identity: macSigned ? undefined : "-",
    // The hardened runtime is required for notarization; with an ad-hoc signature it would block loading the
    // Electron frameworks (library validation), so it is only switched on for a real signature.
    hardenedRuntime: macSigned,
    notarize: macSigned && Boolean(process.env.APPLE_TEAM_ID),
  },
  dmg: {
    // The file name follows the other release files ("Orca-…"), see the site and the release notes.
    artifactName: "Orca-${version}-universal.${ext}",
    writeUpdateInfo: false,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    // The file name stays "Orca-Setup-…" (workflows and release notes refer to it).
    artifactName: "Orca-Setup-${version}.${ext}",
  },
};
