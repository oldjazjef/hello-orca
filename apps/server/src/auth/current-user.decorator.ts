import { createParamDecorator, type ExecutionContext, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { type AuthenticatedUser, getRequestUser } from "./request-user.js";

/** Der vom `AuthGuard` gesetzte Benutzer; nur auf nicht-öffentlichen Endpunkten verwenden. */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthenticatedUser => {
  const user = getRequestUser(context.switchToHttp().getRequest<Request>());
  if (user === undefined) {
    throw new UnauthorizedException();
  }
  return user;
});
