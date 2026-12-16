import type { NextFunction, Request, Response } from "express";

/**
 * Content security policy for the served Angular UI: only own scripts, inline styles (Angular sets
 * component styles), `data:`/`blob:` images, WebSockets for the streams. Files in Files set their own,
 * stricter policy (`files/send-file.ts`) and override this one.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss:",
  "font-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

/** The `Strict-Transport-Security` header applies for one year; it is only set over HTTPS. */
const HSTS = "max-age=31536000; includeSubDomains";

/**
 * Sets security headers on every response (SPA and API) and removes `X-Powered-By`. HSTS only if the request
 * was HTTPS (`req.secure`, behind the reverse proxy via `trust proxy` from `X-Forwarded-Proto`).
 */
export function securityHeaders(request: Request, response: Response, next: NextFunction): void {
  response.removeHeader("X-Powered-By");
  response.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (request.secure) {
    response.setHeader("Strict-Transport-Security", HSTS);
  }
  next();
}
