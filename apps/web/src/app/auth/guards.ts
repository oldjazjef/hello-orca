import { inject } from "@angular/core";
import { type CanActivateFn, Router, type UrlTree } from "@angular/router";
import { map } from "rxjs";
import { AuthState, type Destination } from "./auth-state";

/**
 * Lets the visit through only if `allowed` matches the destination; otherwise redirects:
 * setup open -> /setup, not signed in -> /login, signed in -> start page.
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

/** Protected pages: signed-in users only. */
export const authenticatedGuard: CanActivateFn = allowOnly("app");
/** Login page: only when setup is complete and nobody is signed in. */
export const loginGuard: CanActivateFn = allowOnly("login");
/** Setup page: only while setup is still open. */
export const setupGuard: CanActivateFn = allowOnly("setup");
