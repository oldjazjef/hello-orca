import type { Routes } from "@angular/router";
import { t } from "./i18n/i18n";
import { authenticatedGuard, loginGuard, setupGuard } from "./auth/guards";
import { AdminConnectorsPage } from "./admin/admin-connectors-page";
import { AdminPage } from "./admin/admin-page";
import { HostsPage } from "./host/hosts-page";
import { KnowledgePage } from "./knowledge/knowledge-page";
import { ModelProvidersPage } from "./providers/model-providers-page";
import { InvitePage } from "./invite/invite-page";
import { LoginPage } from "./login/login-page";
import { AccessTokensPage } from "./settings/access-tokens-page";
import { SetupPage } from "./setup/setup-page";
import { AppShell } from "./shell/app-shell";
import { StartPage } from "./start/start-page";
import { TeamTemplatesPage } from "./teams/team-templates-page";
import { MembersPage } from "./workspace/members-page";
import { WorkspacePage } from "./workspace/workspace-page";

export const routes: Routes = [
  // All signed-in pages live inside the frame with the sidebar.
  {
    path: "",
    component: AppShell,
    canActivate: [authenticatedGuard],
    children: [
      { path: "", pathMatch: "full", component: StartPage, title: () => t("ui.routeTitle.home") },
      { path: "settings/tokens", component: AccessTokensPage, title: () => t("ui.routeTitle.accessTokens") },
      { path: "admin", component: AdminPage, title: () => t("ui.routeTitle.serverStatus") },
      { path: "admin/connectors", component: AdminConnectorsPage, title: () => t("ui.routeTitle.connectors") },
      { path: "w/:workspaceId", component: WorkspacePage, title: () => t("ui.routeTitle.overview") },
      { path: "w/:workspaceId/members", component: MembersPage, title: () => t("ui.routeTitle.members") },
      { path: "w/:workspaceId/knowledge", component: KnowledgePage, title: () => t("ui.routeTitle.knowledge") },
      { path: "w/:workspaceId/hosts", component: HostsPage, title: () => t("ui.routeTitle.hosts") },
      { path: "w/:workspaceId/model-providers", component: ModelProvidersPage, title: () => t("ui.routeTitle.modelProviders") },
      { path: "w/:workspaceId/team-templates", component: TeamTemplatesPage, title: () => t("ui.routeTitle.teamTemplates") },
      // The project page with chat and teams is only loaded on demand (initial bundle budget).
      {
        path: "w/:workspaceId/p/:projectId",
        loadComponent: () => import("./project/project-page").then((module) => module.ProjectPage),
        title: () => t("ui.routeTitle.project"),
      },
    ],
  },
  // Without a frame: centred cards.
  { path: "setup", component: SetupPage, title: () => t("ui.routeTitle.setup"), canActivate: [setupGuard] },
  { path: "login", component: LoginPage, title: () => t("ui.routeTitle.login"), canActivate: [loginGuard] },
  // Deliberately without a guard: invitees are not signed in yet. The page asks the server about the session itself.
  { path: "invite/:token", component: InvitePage, title: () => t("ui.routeTitle.invite") },
  { path: "**", redirectTo: "" },
];
