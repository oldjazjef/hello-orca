import { timingSafeEqual } from "node:crypto";
import { type CanActivate, createParamDecorator, type ExecutionContext, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { HOST_ID_HEADER } from "@orca/protocol";
import { and, eq } from "drizzle-orm";
import type { Request } from "express";
import { z } from "zod";
import { hashToken } from "../auth/session.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { hosts, workspaceMembers } from "../db/schema.js";

const hostIds = new WeakMap<Request, string>();
const BEARER = /^Bearer\s+(\S+)$/i;

/**
 * Authenticates a host over HTTP (for endpoints under `/api/host/…` that are exempted from the session guard with `@Public()`):
 * header `x-orca-host-id` and `Authorization: Bearer <host token>`, as in the WebSocket's `hello`.
 */
@Injectable()
export class HostAuthGuard implements CanActivate {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const hostId = z.uuid().safeParse(request.headers[HOST_ID_HEADER]);
    const token = BEARER.exec(request.headers.authorization ?? "")?.[1];
    if (!hostId.success || token === undefined) {
      throw new UnauthorizedException("Host not signed in.");
    }
    const [host] = await this.db
      .select({ tokenHash: hosts.tokenHash, revokedAt: hosts.revokedAt, ownerIsMember: workspaceMembers.userId })
      .from(hosts)
      .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, hosts.workspaceId), eq(workspaceMembers.userId, hosts.ownerUserId)))
      .where(eq(hosts.id, hostId.data))
      .limit(1);
    const valid = host !== undefined && matches(host.tokenHash, token);
    // A host whose owner is no longer a member of the workspace counts as revoked.
    if (!valid || host.revokedAt !== null || host.ownerIsMember === null) {
      throw new UnauthorizedException("Unknown host or invalid token.");
    }
    hostIds.set(request, hostId.data);
    return true;
  }
}

function matches(tokenHash: string, token: string): boolean {
  const expected = Buffer.from(tokenHash, "hex");
  const actual = Buffer.from(hashToken(token), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** The ID of the host signed in via `HostAuthGuard`. */
export const AuthenticatedHost = createParamDecorator((_data: unknown, context: ExecutionContext): string => {
  const hostId = hostIds.get(context.switchToHttp().getRequest<Request>());
  if (hostId === undefined) {
    throw new UnauthorizedException("Host not signed in.");
  }
  return hostId;
});
