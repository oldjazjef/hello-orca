import type { Routes } from "@angular/router";
import { StartPage } from "./start/start-page";

export const routes: Routes = [
  { path: "", pathMatch: "full", component: StartPage, title: "Orca" },
  { path: "**", redirectTo: "" },
];
