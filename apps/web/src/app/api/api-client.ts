import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import {
  HealthResponse,
  type LoginRequest,
  LogoutResponse,
  type SetupRequestInput,
  SetupStatus,
  UserProfile,
  WorkspaceListResponse,
} from "@orca/protocol";
import { map, type Observable } from "rxjs";

/**
 * Typisierter Zugriff auf die Orca-API. Antworten werden zur Laufzeit mit den
 * Zod-Schemas aus `@orca/protocol` validiert; ungültige Antworten führen zu einem Fehler.
 * Verändernde Anfragen senden immer einen JSON-Body (der Server verlangt `application/json`).
 */
@Injectable({ providedIn: "root" })
export class ApiClient {
  private readonly http = inject(HttpClient);

  /** `GET /api/health`. Bei HTTP-Fehlern (z. B. 503) oder ungültigem Body kommt ein Fehler. */
  getHealth(): Observable<HealthResponse> {
    return this.http.get<unknown>("/api/health").pipe(map((body) => HealthResponse.parse(body)));
  }

  getSetupStatus(): Observable<SetupStatus> {
    return this.http.get<unknown>("/api/setup/status").pipe(map((body) => SetupStatus.parse(body)));
  }

  /** `POST /api/setup`: schliesst die Einrichtung ab und meldet den neuen Admin an. */
  completeSetup(request: SetupRequestInput): Observable<UserProfile> {
    return this.http.post<unknown>("/api/setup", request).pipe(map((body) => UserProfile.parse(body)));
  }

  login(request: LoginRequest): Observable<UserProfile> {
    return this.http.post<unknown>("/api/auth/login", request).pipe(map((body) => UserProfile.parse(body)));
  }

  logout(): Observable<LogoutResponse> {
    return this.http.post<unknown>("/api/auth/logout", {}).pipe(map((body) => LogoutResponse.parse(body)));
  }

  logoutAll(): Observable<LogoutResponse> {
    return this.http.post<unknown>("/api/auth/logout-all", {}).pipe(map((body) => LogoutResponse.parse(body)));
  }

  getMe(): Observable<UserProfile> {
    return this.http.get<unknown>("/api/auth/me").pipe(map((body) => UserProfile.parse(body)));
  }

  getWorkspaces(): Observable<WorkspaceListResponse> {
    return this.http.get<unknown>("/api/workspaces").pipe(map((body) => WorkspaceListResponse.parse(body)));
  }
}
