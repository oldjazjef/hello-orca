import type { Request } from "express";

/** Der angemeldete Benutzer einer Anfrage. */
export interface AuthenticatedUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly isInstanceAdmin: boolean;
  /** SHA-256 des Session-Tokens (Primärschlüssel in `sessions`). */
  readonly sessionId: string;
}

const users = new WeakMap<Request, AuthenticatedUser>();

export function setRequestUser(request: Request, user: AuthenticatedUser): void {
  users.set(request, user);
}

export function getRequestUser(request: Request): AuthenticatedUser | undefined {
  return users.get(request);
}
