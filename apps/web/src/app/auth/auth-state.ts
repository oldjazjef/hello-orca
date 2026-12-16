import { HttpErrorResponse } from "@angular/common/http";
import { inject, Injectable, signal } from "@angular/core";
import type { UserProfile } from "@orca/protocol";
import { catchError, map, type Observable, of, switchMap, tap, throwError } from "rxjs";
import { ApiClient } from "../api/api-client";

/** Where a visitor belongs: setup still open, not signed in, or signed in. */
export type Destination = "setup" | "login" | "app";

/** Holds the signed-in user and decides which part of the app is reachable. */
@Injectable({ providedIn: "root" })
export class AuthState {
  private readonly api = inject(ApiClient);
  private readonly userSignal = signal<UserProfile | undefined>(undefined);
  /** Once setup is complete it is never needed again, so a single request is enough. */
  private setupDone = false;

  private readonly setupTokenRequiredSignal = signal(false);

  readonly user = this.userSignal.asReadonly();
  /** The server requires a setup code (`ORCA_SETUP_TOKEN`) for setup; comes from the last status request. */
  readonly setupTokenRequired = this.setupTokenRequiredSignal.asReadonly();

  setUser(user: UserProfile): void {
    this.setupDone = true;
    this.userSignal.set(user);
  }

  clear(): void {
    this.userSignal.set(undefined);
  }

  /** Determines the destination: first the setup status, then the session (`GET /api/auth/me`). */
  resolve(): Observable<Destination> {
    if (this.userSignal() !== undefined) {
      return of("app");
    }
    return this.setupRequired().pipe(
      switchMap((required): Observable<Destination> => (required ? of("setup") : this.currentSession())),
    );
  }

  private setupRequired(): Observable<boolean> {
    if (this.setupDone) {
      return of(false);
    }
    return this.api.getSetupStatus().pipe(
      tap((status) => {
        this.setupDone = !status.setupRequired;
        this.setupTokenRequiredSignal.set(status.setupTokenRequired);
      }),
      map((status) => status.setupRequired),
    );
  }

  /** `app` with a valid session, `login` on 401; other errors (server unreachable) are passed on. */
  private currentSession(): Observable<Destination> {
    return this.api.getMe().pipe(
      tap((user) => {
        this.userSignal.set(user);
      }),
      map((): Destination => "app"),
      catchError((error: unknown) =>
        error instanceof HttpErrorResponse && error.status === 401 ? of<Destination>("login") : throwError(() => error),
      ),
    );
  }
}
