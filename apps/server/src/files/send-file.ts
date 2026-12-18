import { buffer } from "node:stream/consumers";
import type { Response } from "express";
import type { FileDownload } from "./files.service.js";
import { isInlineSafe } from "./mime-types.js";
import { thumbnail } from "./thumbnail.js";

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
  if (notModified(response)) {
    stream.destroy();
    return;
  }
  stream.on("error", () => {
    response.destroy();
  });
  stream.pipe(response);
}

/**
 * Delivers a small PNG preview of an image (`?w=`). The ETag depends on content and width, so clients revalidate cheaply.
 * If the image cannot be scaled, the original goes out instead.
 */
export async function sendThumbnail(response: Response, download: FileDownload, width: number): Promise<void> {
  const { file, stream } = download;
  response.setHeader("ETag", `"${file.sha256}-${String(width)}"`);
  if (notModified(response)) {
    stream.destroy();
    return;
  }
  let source: Buffer;
  try {
    source = await buffer(stream);
  } catch {
    response.destroy();
    return;
  }
  const preview = thumbnail(source, file.mimeType, file.sha256, width);
  const body = preview ?? source;
  response.setHeader("Content-Type", preview === undefined ? file.mimeType : "image/png");
  response.setHeader("Content-Length", String(body.length));
  response.setHeader("Content-Disposition", contentDisposition("inline", file.path));
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  response.setHeader("Cache-Control", "private, no-cache");
  response.end(body);
}

/**
 * Answers `304 Not Modified` when the client already has this version (`If-None-Match` matches the ETag set before),
 * so boards with many images revalidate without loading the bytes again.
 */
function notModified(response: Response): boolean {
  const etag = response.getHeader("ETag");
  const header = response.req.headers["if-none-match"];
  if (typeof etag !== "string" || header === undefined) {
    return false;
  }
  const tags = header.split(",").map((tag) => tag.trim().replace(/^W\//, ""));
  if (!tags.includes(etag) && !tags.includes("*")) {
    return false;
  }
  response.removeHeader("Content-Length");
  response.removeHeader("Content-Type");
  response.status(304).end();
  return true;
}
