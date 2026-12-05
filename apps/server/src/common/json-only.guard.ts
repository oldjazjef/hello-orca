import { type CanActivate, type ExecutionContext, Injectable, UnsupportedMediaTypeException } from "@nestjs/common";
import type { Request } from "express";

const MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const JSON_CONTENT_TYPE = /^application\/json\s*(;|$)/i;

/**
 * CSRF-Schutz (zusammen mit `SameSite=Lax`-Cookies): Verändernde Anfragen müssen `Content-Type: application/json`
 * senden. Browser dürfen diesen Typ bei Cross-Site-Formularen nicht setzen, und für `fetch` wäre ein CORS-Preflight
 * nötig, den der Server nie freigibt.
 */
@Injectable()
export class JsonOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!MUTATING_METHODS.has(request.method)) {
      return true;
    }
    if (JSON_CONTENT_TYPE.test(request.headers["content-type"] ?? "")) {
      return true;
    }
    throw new UnsupportedMediaTypeException("Verändernde Anfragen müssen Content-Type application/json verwenden.");
  }
}
