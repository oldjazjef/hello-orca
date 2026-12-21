import type { Messages } from "../en";

export const ui: Messages["ui"] = {
  resizeHandle: {
    label: "Breite ändern",
    title: "Zum Ändern der Breite ziehen, Doppelklick setzt zurück",
  },
  tabBar: { waiting: "wartet auf dich", label: "Bereiche" },
  imageViewer: {
    label: "Bildansicht",
    counter: "{index} / {count}",
    previous: "Vorheriges Bild (←)",
    next: "Nächstes Bild (→)",
    openTab: "In neuem Tab öffnen",
  },
  stream: {
    idle: "Keine Live-Verbindung",
    connecting: "Verbindung wird aufgebaut …",
    open: "Live verbunden",
    reconnecting: "Verbindung wird wiederhergestellt …",
  },
  health: {
    loading: "Status wird geladen …",
    unreachable: "Der Server ist nicht erreichbar oder antwortet fehlerhaft.",
    retry: "Erneut versuchen",
    server: "Server",
    serverOk: "läuft",
    serverError: "Fehler",
    database: "Datenbank",
    databaseUp: "verbunden",
    databaseDown: "nicht erreichbar",
  },
  routeTitle: {
    home: "hello-orca",
    serverStatus: "Server-Status – hello-orca",
    connectors: "Konnektoren – hello-orca",
    overview: "Übersicht – hello-orca",
    members: "Mitglieder – hello-orca",
    modelProviders: "Modell-Anbieter – hello-orca",
    teamTemplates: "Team-Vorlagen – hello-orca",
    knowledge: "Wissen – hello-orca",
    hosts: "Hosts – hello-orca",
    accessTokens: "Zugriffstoken – hello-orca",
    project: "Projekt – hello-orca",
    setup: "hello-orca einrichten",
    login: "Anmelden – hello-orca",
    invite: "Einladung – hello-orca",
  },
};
