import type { SessionClient } from "@orca/protocol";
import type { Request } from "express";

/** The signed-in user of a request. */
export interface AuthenticatedUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly isInstanceAdmin: boolean;
  /** SHA-256 of the session token (primary key in `sessions`). */
  readonly sessionId: string;
  /** Kind of client the session was signed in with. */
  readonly client: SessionClient;
}

const users = new WeakMap<Request, AuthenticatedUser>();

export function setRequestUser(request: Request, user: AuthenticatedUser): void {
  users.set(request, user);
}

export function getRequestUser(request: Request): AuthenticatedUser | undefined {
  return users.get(request);
}
