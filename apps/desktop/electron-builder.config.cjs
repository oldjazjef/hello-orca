// electron-builder-Konfiguration für hello-orca Desktop. Gebaut wird per `pnpm package:win` bzw. im
// Workflow `_desktop.yml` (Windows, NSIS, x64). Die Version kommt beim Aufruf per
// `-c.extraMetadata.version=X.Y.Z` (Tag ohne „v“), sonst gilt die Version aus package.json.
//
// Signierung ist noch nicht eingerichtet: CSC_IDENTITY_AUTO_DISCOVERY=false im Workflow. Später
// per Repository-Secrets CSC_LINK und CSC_KEY_PASSWORD (siehe README).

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
  // Compose-Dateien des lokalen Servers (docker-compose.yml, .env.example, Caddyfile): liegen im Paket
  // unter resources/server; docker kann sie nicht aus der asar lesen, die App kopiert sie in den Benutzerordner.
  // Quelle ist dist/server-bundle (scripts/copy-static.mjs).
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
    // Dateiname bleibt «Orca-Setup-…» (Workflows und Release-Notizen verweisen darauf).
    artifactName: "Orca-Setup-${version}.${ext}",
  },
};
