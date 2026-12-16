import { createParamDecorator, type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { type AuthenticatedUser, getRequestUser } from "./request-user.js";

/** The user set by the `AuthGuard`; only use on non-public endpoints. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthenticatedUser => {
  const user = getRequestUser(context.switchToHttp().getRequest<Request>());
  if (user === undefined) {
    throw new UnauthorizedException();
  }
  return user;
});
