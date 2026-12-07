import type { Routes } from "@angular/router";
import { authenticatedGuard, loginGuard, setupGuard } from "./auth/guards";
import { AdminPage } from "./admin/admin-page";
import { HostsPage } from "./host/hosts-page";
import { InvitePage } from "./invite/invite-page";
import { LoginPage } from "./login/login-page";
import { SetupPage } from "./setup/setup-page";
import { StartPage } from "./start/start-page";
import { MembersPage } from "./workspace/members-page";
import { WorkspacePage } from "./workspace/workspace-page";

export const routes: Routes = [
  { path: "", pathMatch: "full", component: StartPage, title: "Orca", canActivate: [authenticatedGuard] },
  { path: "admin", component: AdminPage, title: "Server-Status – Orca", canActivate: [authenticatedGuard] },
  { path: "setup", component: SetupPage, title: "Orca einrichten", canActivate: [setupGuard] },
  { path: "login", component: LoginPage, title: "Anmelden – Orca", canActivate: [loginGuard] },
  { path: "w/:workspaceId", component: WorkspacePage, title: "Workspace – Orca", canActivate: [authenticatedGuard] },
  { path: "w/:workspaceId/members", component: MembersPage, title: "Mitglieder – Orca", canActivate: [authenticatedGuard] },
  { path: "w/:workspaceId/hosts", component: HostsPage, title: "Hosts – Orca", canActivate: [authenticatedGuard] },
  // Projektseite mit Chat und Teams wird erst bei Bedarf geladen (Budget des Initial-Bundles).
  {
    path: "w/:workspaceId/p/:projectId",
    loadComponent: () => import("./project/project-page").then((module) => module.ProjectPage),
    title: "Projekt – Orca",
    canActivate: [authenticatedGuard],
  },
  // Bewusst ohne Guard: Eingeladene sind noch nicht angemeldet. Die Seite fragt die Session selbst über den Server ab.
  { path: "invite/:token", component: InvitePage, title: "Einladung – Orca" },
  { path: "**", redirectTo: "" },
];
