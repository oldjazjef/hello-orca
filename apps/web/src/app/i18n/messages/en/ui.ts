import type { MessageTree } from "../../types";

/** Texts of the shared UI building blocks, the live stream, the health check and route titles. */
export const ui = {
  resizeHandle: {
    label: "Resize",
    title: "Drag to resize, double-click to reset",
  },
  tabBar: { waiting: "waiting on you", label: "Sections" },
  imageViewer: {
    label: "Image viewer",
    counter: "{index} / {count}",
    previous: "Previous image (←)",
    next: "Next image (→)",
    openTab: "Open in new tab",
  },
  stream: {
    idle: "No live connection",
    connecting: "Connecting …",
    open: "Live connected",
    reconnecting: "Reconnecting …",
  },
  health: {
    loading: "Loading status …",
    unreachable: "The server is unreachable or responds incorrectly.",
    retry: "Try again",
    server: "Server",
    serverOk: "running",
    serverError: "error",
    database: "Database",
    databaseUp: "connected",
    databaseDown: "unreachable",
  },
  routeTitle: {
    home: "hello-orca",
    serverStatus: "Server status – hello-orca",
    connectors: "Connectors – hello-orca",
    overview: "Overview – hello-orca",
    members: "Members – hello-orca",
    modelProviders: "Model providers – hello-orca",
    teamTemplates: "Team templates – hello-orca",
    knowledge: "Knowledge – hello-orca",
    hosts: "Hosts – hello-orca",
    accessTokens: "Access tokens – hello-orca",
    project: "Project – hello-orca",
    setup: "Set up hello-orca",
    login: "Sign in – hello-orca",
    invite: "Invitation – hello-orca",
  },
} as const satisfies MessageTree;
