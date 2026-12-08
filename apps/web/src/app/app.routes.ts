import type { Routes } from "@angular/router";
import { authenticatedGuard, loginGuard, setupGuard } from "./auth/guards";
import { AdminPage } from "./admin/admin-page";
import { HostsPage } from "./host/hosts-page";
import { InvitePage } from "./invite/invite-page";
import { LoginPage } from "./login/login-page";
import { SetupPage } from "./setup/setup-page";
import { AppShell } from "./shell/app-shell";
import { StartPage } from "./start/start-page";
import { MembersPage } from "./workspace/members-page";
import { WorkspacePage } from "./workspace/workspace-page";

export const routes: Routes = [
  // Alle angemeldeten Seiten liegen im Rahmen mit Seitenleiste.
  {
    path: "",
    component: AppShell,
    canActivate: [authenticatedGuard],
    children: [
      { path: "", pathMatch: "full", component: StartPage, title: "hello-orca" },
      { path: "admin", component: AdminPage, title: "Server-Status – hello-orca" },
      { path: "w/:workspaceId", component: WorkspacePage, title: "Übersicht – hello-orca" },
      { path: "w/:workspaceId/members", component: MembersPage, title: "Mitglieder – hello-orca" },
      { path: "w/:workspaceId/hosts", component: HostsPage, title: "Hosts – hello-orca" },
      // Projektseite mit Chat und Teams wird erst bei Bedarf geladen (Budget des Initial-Bundles).
      {
        path: "w/:workspaceId/p/:projectId",
        loadComponent: () => import("./project/project-page").then((module) => module.ProjectPage),
        title: "Projekt – hello-orca",
      },
    ],
  },
  // Ohne Rahmen: zentrierte Karten.
  { path: "setup", component: SetupPage, title: "hello-orca einrichten", canActivate: [setupGuard] },
  { path: "login", component: LoginPage, title: "Anmelden – hello-orca", canActivate: [loginGuard] },
  // Bewusst ohne Guard: Eingeladene sind noch nicht angemeldet. Die Seite fragt die Session selbst über den Server ab.
  { path: "invite/:token", component: InvitePage, title: "Einladung – hello-orca" },
  { path: "**", redirectTo: "" },
];
