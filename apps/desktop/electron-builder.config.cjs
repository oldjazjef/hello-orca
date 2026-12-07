// electron-builder-Konfiguration für Orca Desktop. Gebaut wird per `pnpm package:win` bzw. im
// Workflow `_desktop.yml` (Windows, NSIS, x64). Die Version kommt beim Aufruf per
// `-c.extraMetadata.version=X.Y.Z` (Tag ohne „v“), sonst gilt die Version aus package.json.
//
// Signierung ist noch nicht eingerichtet: CSC_IDENTITY_AUTO_DISCOVERY=false im Workflow. Später
// per Repository-Secrets CSC_LINK und CSC_KEY_PASSWORD (siehe README).

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "ch.orca.desktop",
  productName: "Orca",
  copyright: "Orca",
  directories: {
    output: "release",
    buildResources: "build",
  },
  files: ["dist/**", "package.json", "!**/*.map"],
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
    artifactName: "${productName}-Setup-${version}.${ext}",
  },
};
