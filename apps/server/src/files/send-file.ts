import type { Response } from "express";
import type { FileDownload } from "./files.service.js";
import { isInlineSafe } from "./mime-types.js";

/** Dateiname für `Content-Disposition` (RFC 6266/5987), ASCII-Fallback plus UTF-8-Variante. */
function contentDisposition(kind: "inline" | "attachment", path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Liefert eine Datei der Ablage aus. Nur Bilder und PDF dürfen im Browser angezeigt werden; alles andere (auch SVG und
 * HTML) kommt als Download. `nosniff` und eine Sandbox-CSP verhindern, dass ein Inhalt als Seite der Instanz läuft.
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
