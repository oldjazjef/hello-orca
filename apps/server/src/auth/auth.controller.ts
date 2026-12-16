import { Controller, Get, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { ChangePasswordRequest, LoginRequest, type LogoutResponse, type OkResponse, type SessionClient, type UserProfile } from "@orca/protocol";
import type { Request, Response } from "express";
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
   * Rate limit per IP (see `ORCA_LOGIN_RATE_LIMIT`). The counter lives in the process's memory and
   * is therefore not shared across multiple replicas; for the single instance that is enough for now.
   */
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: () => loadConfig().loginRateLimit, ttl: 60_000 } })
  @Post("login")
  @HttpCode(200)
  async login(
    @ZodBody(LoginRequest) body: LoginRequest,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<UserProfile> {
    const { user, session } = await this.auth.login(body, sessionClient(body.client, request.get("user-agent")));
    this.cookies.set(response, session.token, session.expiresAt);
    return user;
  }

  /** Password change; with the same rate limit per IP as sign-in, ends all other sessions. */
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

  /** FR-AUTH-03: ends all sessions of the user, including on other devices. */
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

/**
 * Kind of client of a new session. The mobile app is a Dart HTTP client (`User-Agent: Dart/…`); such requests count
 * as `app` even if they claim otherwise or are from an older app that sends no `client`, so remote work cannot be
 * bypassed by leaving the field out.
 */
export function sessionClient(declared: SessionClient | undefined, userAgent: string | undefined): SessionClient {
  if (userAgent?.startsWith("Dart/") === true) {
    return "app";
  }
  return declared ?? "web";
}
