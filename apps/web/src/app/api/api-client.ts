import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { HealthResponse } from "@orca/protocol";
import { map, type Observable } from "rxjs";

/**
 * Typisierter Zugriff auf die Orca-API. Antworten werden zur Laufzeit mit den
 * Zod-Schemas aus `@orca/protocol` validiert; ungültige Antworten führen zu einem Fehler.
 */
@Injectable({ providedIn: "root" })
export class ApiClient {
  private readonly http = inject(HttpClient);

  /** `GET /api/health`. Bei HTTP-Fehlern (z. B. 503) oder ungültigem Body kommt ein Fehler. */
  getHealth(): Observable<HealthResponse> {
    return this.http.get<unknown>("/api/health").pipe(map((body) => HealthResponse.parse(body)));
  }
}
