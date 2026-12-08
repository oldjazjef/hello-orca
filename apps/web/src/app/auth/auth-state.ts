import { HttpErrorResponse } from "@angular/common/http";
import { inject, Injectable, signal } from "@angular/core";
import type { UserProfile } from "@orca/protocol";
import { catchError, map, type Observable, of, switchMap, tap, throwError } from "rxjs";
import { ApiClient } from "../api/api-client";

/** Wohin ein Besucher gehört: Einrichtung offen, nicht angemeldet oder angemeldet. */
export type Destination = "setup" | "login" | "app";

/** Hält den angemeldeten Benutzer und entscheidet, welcher Bereich der App erreichbar ist. */
@Injectable({ providedIn: "root" })
export class AuthState {
  private readonly api = inject(ApiClient);
  private readonly userSignal = signal<UserProfile | undefined>(undefined);
  /** Nach abgeschlossener Einrichtung wird sie nie wieder nötig, daher reicht ein einmaliger Abruf. */
  private setupDone = false;

  private readonly setupTokenRequiredSignal = signal(false);

  readonly user = this.userSignal.asReadonly();
  /** Der Server verlangt für die Einrichtung einen Setup-Code (`ORCA_SETUP_TOKEN`); stammt aus dem letzten Statusabruf. */
  readonly setupTokenRequired = this.setupTokenRequiredSignal.asReadonly();

  setUser(user: UserProfile): void {
    this.setupDone = true;
    this.userSignal.set(user);
  }

  clear(): void {
    this.userSignal.set(undefined);
  }

  /** Ermittelt das Ziel: erst Einrichtungsstatus, dann die Session (`GET /api/auth/me`). */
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

  /** `app` mit gültiger Session, `login` bei 401; andere Fehler (Server nicht erreichbar) werden weitergereicht. */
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
