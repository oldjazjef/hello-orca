import type { Response } from "express";
import type { FileDownload } from "./files.service.js";
import { isInlineSafe } from "./mime-types.js";

/** File name for `Content-Disposition` (RFC 6266/5987), ASCII fallback plus UTF-8 variant. */
function contentDisposition(kind: "inline" | "attachment", path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Delivers a file from Files. Only images and PDF may be displayed in the browser; everything else (including SVG and
 * HTML) comes as a download. `nosniff` and a sandbox CSP prevent content from running as a page of the instance.
 */
export function sendFile(response: Response, download: FileDownload, forceDownload: boolean): void {
  const { file, stream } = download;
  const inline = !forceDownload && isInlineSafe(file.mimeType);
  response.setHeader("Content-Type", file.mimeType);
  response.setHeader("Content-Length", String(file.sizeBytes));
  response.setHeader("Content-Disposition", contentDisposition(inline ? "inline" : "attachment", file.path));
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  response.setHeader("Cache-Control", "private, no-cache");
  response.setHeader("ETag", `"${file.sha256}"`);
  stream.on("error", () => {
    response.destroy();
  });
  stream.pipe(response);
}
