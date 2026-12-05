import { Inject, Injectable } from "@nestjs/common";
import type { Request, Response } from "express";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";

export const SESSION_COOKIE_NAME = "orca_session";

/** Liest den Wert eines Cookies aus dem `Cookie`-Header. */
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

@Injectable()
export class SessionCookieService {
  private readonly secure: boolean;

  constructor(@Inject(CONFIG) config: AppConfig) {
    this.secure = config.nodeEnv === "production";
  }

  read(request: Request): string | undefined {
    const value = readCookie(request.headers.cookie, SESSION_COOKIE_NAME);
    return value === undefined || value === "" ? undefined : value;
  }

  set(response: Response, token: string, expiresAt: Date): void {
    response.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: this.secure,
      path: "/",
      expires: expiresAt,
    });
  }

  clear(response: Response): void {
    response.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: "lax", secure: this.secure, path: "/" });
  }
}
