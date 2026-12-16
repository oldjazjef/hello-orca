import { Inject, Injectable } from "@nestjs/common";
import type { Request, Response } from "express";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";

export const SESSION_COOKIE_NAME = "orca_session";

/** Reads the value of a cookie from the `Cookie` header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) {
    return undefined;
  }
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator > 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return undefined;
}

/**
 * Whether the session cookie gets `Secure`: only in production and only when the request came over HTTPS (`req.secure`,
 * behind the reverse proxy via `trust proxy` and `X-Forwarded-Proto`). Browsers drop `Secure` cookies from plain-HTTP
 * origins other than localhost, so a server in the home network (`http://192.168.1.20`, ORCA_TLS_MODE=off) could not
 * keep a session otherwise.
 */
export function secureCookie(production: boolean, requestSecure: boolean): boolean {
  return production && requestSecure;
}

@Injectable()
export class SessionCookieService {
  private readonly production: boolean;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.production = config.nodeEnv === "production";
  }

  private secure(response: Response): boolean {
    return secureCookie(this.production, response.req.secure);
  }

  read(request: Request): string | undefined {
    const value = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    return value === undefined || value === "" ? undefined : value;
  }

  set(response: Response, token: string, expiresAt: Date): void {
    response.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.secure(response),
      path: "/",
      expires: expiresAt,
    });
  }

  clear(response: Response): void {
    response.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: "lax", secure: this.secure(response), path: "/" });
  }
}
