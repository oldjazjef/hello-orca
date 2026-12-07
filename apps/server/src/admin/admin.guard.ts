import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { getRequestUser } from "../auth/request-user.js";

/** Lässt nur Instanz-Admins durch (sonst 403). Setzt den globalen `AuthGuard` voraus, der den Benutzer der Anfrage bestimmt. */
@Injectable()
export class InstanceAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = getRequestUser(context.switchToHttp().getRequest<Request>());
    if (user === undefined) {
      throw new UnauthorizedException("Nicht angemeldet.");
    }
    if (!user.isInstanceAdmin) {
      throw new ForbiddenException("Dafür sind Instanz-Adminrechte nötig.");
    }
    return true;
  }
}
