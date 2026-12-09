import type { NextFunction, Request, Response } from "express";

/**
 * Content-Security-Policy für die ausgelieferte Angular-Oberfläche: nur eigene Skripte, Inline-Styles (Angular setzt
 * Komponentenstile), `data:`/`blob:`-Bilder, WebSockets für die Streams. Dateien der Ablage setzen ihre eigene,
 * strengere Policy (`files/send-file.ts`) und überschreiben diese.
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

/** Der Header `Strict-Transport-Security` gilt ein Jahr; er wird nur über HTTPS gesetzt. */
const HSTS = "max-age=31536000; includeSubDomains";

/**
 * Setzt Sicherheits-Header auf jede Antwort (SPA und API) und entfernt `X-Powered-By`. HSTS nur, wenn die Anfrage
 * HTTPS war (`req.secure`, hinter dem Reverse-Proxy über `trust proxy` aus `X-Forwarded-Proto`).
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
