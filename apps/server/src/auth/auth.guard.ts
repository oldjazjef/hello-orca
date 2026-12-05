import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";
import { IS_PUBLIC_KEY } from "./public.decorator.js";
import { setRequestUser } from "./request-user.js";
import { SessionCookieService } from "./session-cookie.service.js";
import { SessionService } from "./session.service.js";

/** Globaler Guard: alles braucht eine gültige Session, ausser mit `@Public()` markierte Endpunkte. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly cookies: SessionCookieService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]) === true) {
      return true;
    }
    const request = context.switchToHttp().getRequest<Request>();
    const token = this.cookies.read(request);
    const session = token === undefined ? undefined : await this.sessions.authenticate(token);
    if (token === undefined || session === undefined) {
      throw new UnauthorizedException("Nicht angemeldet.");
    }
    setRequestUser(request, session.user);
    if (session.renewedUntil !== undefined) {
      this.cookies.set(context.switchToHttp().getResponse<Response>(), token, session.renewedUntil);
    }
    return true;
  }
}
