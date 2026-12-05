import type { Routes } from "@angular/router";
import { authenticatedGuard, loginGuard, setupGuard } from "./auth/guards";
import { LoginPage } from "./login/login-page";
import { SetupPage } from "./setup/setup-page";
import { StartPage } from "./start/start-page";

export const routes: Routes = [
  { path: "", pathMatch: "full", component: StartPage, title: "Orca", canActivate: [authenticatedGuard] },
  { path: "setup", component: SetupPage, title: "Orca einrichten", canActivate: [setupGuard] },
  { path: "login", component: LoginPage, title: "Anmelden – Orca", canActivate: [loginGuard] },
  { path: "**", redirectTo: "" },
];
