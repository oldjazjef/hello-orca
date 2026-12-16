import { HttpErrorResponse, type HttpInterceptorFn } from "@angular/common/http";
import { inject } from "@angular/core";
import { Router } from "@angular/router";
import { catchError, throwError } from "rxjs";
import { AuthState } from "./auth-state";

/** Requests where 401 is expected and handled by the page or the guard itself. */
const HANDLED_LOCALLY: readonly string[] = ["/api/auth/login", "/api/auth/me", "/api/setup"];

/** On 401 (session expired or ended), back to sign-in. */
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
