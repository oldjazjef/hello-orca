import { type CanActivate, type ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { getRequestUser } from "../auth/request-user.js";

/** Lets only instance admins through (otherwise 403). Requires the global `AuthGuard`, which determines the request's user. */
@Injectable()
export class InstanceAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = getRequestUser(context.switchToHttp().getRequest<Request>());
    if (user === undefined) {
      throw new UnauthorizedException("Not signed in.");
    }
    if (!user.isInstanceAdmin) {
      throw new ForbiddenException("Instance admin rights are required for this.");
    }
    return true;
  }
}
