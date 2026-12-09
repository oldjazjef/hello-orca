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
 * Authentisiert einen Host über HTTP (für Endpunkte unter `/api/host/…`, die mit `@Public()` vom Session-Guard ausgenommen
 * sind): Header `x-orca-host-id` und `Authorization: Bearer <Host-Token>`, wie im `hello` des WebSockets.
 */
@Injectable()
export class HostAuthGuard implements CanActivate {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const hostId = z.uuid().safeParse(request.headers[HOST_ID_HEADER]);
    const token = BEARER.exec(request.headers.authorization ?? "")?.[1];
    if (!hostId.success || token === undefined) {
      throw new UnauthorizedException("Host nicht angemeldet.");
    }
    const [host] = await this.db
      .select({ tokenHash: hosts.tokenHash, revokedAt: hosts.revokedAt, ownerIsMember: workspaceMembers.userId })
      .from(hosts)
      .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, hosts.workspaceId), eq(workspaceMembers.userId, hosts.ownerUserId)))
      .where(eq(hosts.id, hostId.data))
      .limit(1);
    const valid = host !== undefined && matches(host.tokenHash, token);
    // Ein Host, dessen Besitzer nicht mehr Mitglied des Workspace ist, gilt als widerrufen.
    if (!valid || host.revokedAt !== null || host.ownerIsMember === null) {
      throw new UnauthorizedException("Unbekannter Host oder ungültiges Token.");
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

/** Die ID des per `HostAuthGuard` angemeldeten Hosts. */
export const AuthenticatedHost = createParamDecorator((_data: unknown, context: ExecutionContext): string => {
  const hostId = hostIds.get(context.switchToHttp().getRequest<Request>());
  if (hostId === undefined) {
    throw new UnauthorizedException("Host nicht angemeldet.");
  }
  return hostId;
});
