import { HttpErrorResponse, type HttpInterceptorFn } from "@angular/common/http";
import { inject } from "@angular/core";
import { Router } from "@angular/router";
import { catchError, throwError } from "rxjs";
import { AuthState } from "./auth-state";

/** Anfragen, bei denen 401 erwartet ist und von der Seite bzw. dem Guard selbst behandelt wird. */
const HANDLED_LOCALLY: readonly string[] = ["/api/auth/login", "/api/auth/me", "/api/setup"];

/** Bei 401 (Session abgelaufen oder beendet) zurück zur Anmeldung. */
export const unauthorizedInterceptor: HttpInterceptorFn = (request, next) => {
  const router = inject(Router);
  const authState = inject(AuthState);
  return next(request).pipe(
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && error.status === 401 && !HANDLED_LOCALLY.some((path) => request.url.startsWith(path))) {
        authState.clear();
        void router.navigateByUrl("/login");
      }
      return throwError(() => error);
    }),
  );
};
