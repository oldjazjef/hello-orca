import { inject } from "@angular/core";
import { type CanActivateFn, Router, type UrlTree } from "@angular/router";
import { map } from "rxjs";
import { AuthState, type Destination } from "./auth-state";

/**
 * Lässt nur zu, wenn `allowed` dem Ziel entspricht; sonst Umleitung:
 * Einrichtung offen -> /setup, nicht angemeldet -> /login, angemeldet -> Startseite.
 */
function allowOnly(allowed: Destination): CanActivateFn {
  return () => {
    const router = inject(Router);
    const paths: Record<Destination, UrlTree> = {
      setup: router.createUrlTree(["/setup"]),
      login: router.createUrlTree(["/login"]),
      app: router.createUrlTree(["/"]),
    };
    return inject(AuthState)
      .resolve()
      .pipe(map((destination) => (destination === allowed ? true : paths[destination])));
  };
}

/** Geschützte Seiten: nur für angemeldete Benutzer. */
export const authenticatedGuard: CanActivateFn = allowOnly("app");
/** Login-Seite: nur wenn die Einrichtung fertig ist und niemand angemeldet ist. */
export const loginGuard: CanActivateFn = allowOnly("login");
/** Setup-Seite: nur solange die Einrichtung noch offen ist. */
export const setupGuard: CanActivateFn = allowOnly("setup");
