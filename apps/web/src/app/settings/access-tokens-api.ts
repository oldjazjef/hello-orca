import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { AccessTokenListResponse, type AccessTokenScope, CreateAccessTokenResponse, OkResponse } from "@orca/protocol";
import { map, type Observable } from "rxjs";

export interface NewAccessToken {
  readonly name: string;
  readonly scope: AccessTokenScope;
  readonly allProjects: boolean;
  readonly projectIds: readonly string[];
  readonly expiresInDays: number | null;
}

/** The signed-in person's personal access tokens. */
@Injectable({ providedIn: "root" })
export class AccessTokensApi {
  private readonly http = inject(HttpClient);

  list(): Observable<AccessTokenListResponse> {
    return this.http.get<unknown>("/api/access-tokens").pipe(map((body) => AccessTokenListResponse.parse(body)));
  }

  create(request: NewAccessToken): Observable<CreateAccessTokenResponse> {
    return this.http.post<unknown>("/api/access-tokens", request).pipe(map((body) => CreateAccessTokenResponse.parse(body)));
  }

  revoke(tokenId: string): Observable<OkResponse> {
    return this.http.delete<unknown>(`/api/access-tokens/${tokenId}`).pipe(map((body) => OkResponse.parse(body)));
  }
}
