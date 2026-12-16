// electron-builder configuration for hello-orca Desktop. Built with `pnpm package:win` or in the
// `_desktop.yml` workflow (Windows, NSIS, x64). The version is passed on the command line as
// `-c.extraMetadata.version=X.Y.Z` (tag without "v"), otherwise the version from package.json applies.
//
// Code signing is not set up yet: CSC_IDENTITY_AUTO_DISCOVERY=false in the workflow. Later via
// the repository secrets CSC_LINK and CSC_KEY_PASSWORD (see README).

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
  win: {
    target: [{ target: "nsis", arch: ["x64"] }],
    icon: "build/icon.ico",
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
