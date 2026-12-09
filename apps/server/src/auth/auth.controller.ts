import { Controller, Get, HttpCode, Post, Res, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { ChangePasswordRequest, LoginRequest, type LogoutResponse, type OkResponse, type UserProfile } from "@orca/protocol";
import type { Response } from "express";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { loadConfig } from "../config/env.js";
import { AuthService } from "./auth.service.js";
import { CurrentUser } from "./current-user.decorator.js";
import { Public } from "./public.decorator.js";
import type { AuthenticatedUser } from "./request-user.js";
import { SessionCookieService } from "./session-cookie.service.js";
import { SessionService } from "./session.service.js";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly cookies: SessionCookieService,
  ) {}

  /**
   * Rate-Limit pro IP (siehe `ORCA_LOGIN_RATE_LIMIT`). Der Zähler liegt im Arbeitsspeicher des Prozesses und
   * ist damit bei mehreren Replikas nicht gemeinsam; für die Einzel-Instanz genügt das vorerst.
   */
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: () => loadConfig().loginRateLimit, ttl: 60_000 } })
  @Post("login")
  @HttpCode(200)
  async login(@ZodBody(LoginRequest) body: LoginRequest, @Res({ passthrough: true }) response: Response): Promise<UserProfile> {
    const { user, session } = await this.auth.login(body);
    this.cookies.set(response, session.token, session.expiresAt);
    return user;
  }

  /** Passwortwechsel; mit demselben Rate-Limit pro IP wie die Anmeldung, beendet alle anderen Sessions. */
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: () => loadConfig().loginRateLimit, ttl: 60_000 } })
  @Post("password")
  @HttpCode(200)
  async changePassword(@CurrentUser() user: AuthenticatedUser, @ZodBody(ChangePasswordRequest) body: ChangePasswordRequest): Promise<OkResponse> {
    await this.auth.changePassword(user.id, user.sessionId, body);
    return { ok: true };
  }

  @Post("logout")
  @HttpCode(200)
  async logout(@CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) response: Response): Promise<LogoutResponse> {
    await this.sessions.revoke(user.sessionId);
    this.cookies.clear(response);
    return { ok: true };
  }

  /** FR-AUTH-03: beendet alle Sessions des Benutzers, auch auf anderen Geräten. */
  @Post("logout-all")
  @HttpCode(200)
  async logoutAll(@CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) response: Response): Promise<LogoutResponse> {
    await this.sessions.revokeAll(user.id);
    this.cookies.clear(response);
    return { ok: true };
  }

  @Get("me")
  me(@CurrentUser() user: AuthenticatedUser): UserProfile {
    return { id: user.id, email: user.email, displayName: user.displayName, isInstanceAdmin: user.isInstanceAdmin };
  }
}
