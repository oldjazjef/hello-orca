import { type CanActivate, type ExecutionContext, Injectable, SetMetadata, UnsupportedMediaTypeException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { UPLOAD_HEADER } from "@orca/protocol";
import type { Request } from "express";

const MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const JSON_CONTENT_TYPE = /^application\/json\s*(;|$)/i;
const OCTET_STREAM = /^application\/octet-stream\s*(;|$)/i;
const BINARY_UPLOAD_KEY = "orca:binaryUpload";
const ANY_CONTENT_TYPE_KEY = "orca:anyContentType";

/**
 * Exempts an endpoint from the content type check. Only for endpoints that do not use a session cookie and read no body
 * (a webhook authenticated by its own secret): without a cookie a cross-site request has nothing to ride on.
 */
export const AnyContentType = (): MethodDecorator => SetMetadata(ANY_CONTENT_TYPE_KEY, true);

/**
 * Allows an endpoint uploads with `Content-Type: application/octet-stream` if the header `x-orca-upload` is set.
 * A custom header forces a CORS preflight on cross-site requests; the CSRF protection therefore remains.
 */
export const BinaryUpload = (): MethodDecorator => SetMetadata(BINARY_UPLOAD_KEY, true);

/**
 * CSRF protection (together with `SameSite=Lax` cookies): modifying requests must send `Content-Type: application/json`.
 * Browsers may not set this type on cross-site forms, and for `fetch` a CORS preflight would be
 * needed, which the server never allows.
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
    if (this.reflector.get<boolean | undefined>(ANY_CONTENT_TYPE_KEY, context.getHandler()) === true) {
      return true;
    }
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
    throw new UnsupportedMediaTypeException("Modifying requests must use Content-Type application/json.");
  }
}
