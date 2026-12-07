import { type CanActivate, type ExecutionContext, Injectable, SetMetadata, UnsupportedMediaTypeException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { UPLOAD_HEADER } from "@orca/protocol";
import type { Request } from "express";

const MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const JSON_CONTENT_TYPE = /^application\/json\s*(;|$)/i;
const OCTET_STREAM = /^application\/octet-stream\s*(;|$)/i;
const BINARY_UPLOAD_KEY = "orca:binaryUpload";

/**
 * Erlaubt einem Endpunkt Uploads mit `Content-Type: application/octet-stream`, wenn der Header `x-orca-upload` gesetzt
 * ist. Ein eigener Header erzwingt bei Cross-Site-Anfragen einen CORS-Preflight; der CSRF-Schutz bleibt also bestehen.
 */
export const BinaryUpload = (): MethodDecorator => SetMetadata(BINARY_UPLOAD_KEY, true);

/**
 * CSRF-Schutz (zusammen mit `SameSite=Lax`-Cookies): Verändernde Anfragen müssen `Content-Type: application/json`
 * senden. Browser dürfen diesen Typ bei Cross-Site-Formularen nicht setzen, und für `fetch` wäre ein CORS-Preflight
 * nötig, den der Server nie freigibt.
 */
@Injectable()
export class JsonOnlyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!MUTATING_METHODS.has(request.method)) {
      return true;
    }
    const contentType = request.headers["content-type"] ?? "";
    if (JSON_CONTENT_TYPE.test(contentType)) {
      return true;
    }
    if (
      this.reflector.get<boolean | undefined>(BINARY_UPLOAD_KEY, context.getHandler()) === true &&
      OCTET_STREAM.test(contentType) &&
      request.headers[UPLOAD_HEADER] !== undefined
    ) {
      return true;
    }
    throw new UnsupportedMediaTypeException("Verändernde Anfragen müssen Content-Type application/json verwenden.");
  }
}
