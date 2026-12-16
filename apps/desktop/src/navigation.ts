import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Is `url` on the same origin as the hello-orca server? */
export function isAppUrl(url: string, serverOrigin: string): boolean {
  try {
    const origin = new URL(serverOrigin).origin;
    return origin !== "null" && new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** Is `url` an http(s) address that may be opened in the browser outside the app? */
export function isExternalHttpUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Is `url` a file from the renderer directory (settings and offline pages)?
 * Compares file paths instead of URL text so drive letters and letter case are correct on Windows.
 */
export function isLocalRendererUrl(url: string, rendererDir: string): boolean {
  try {
    const target = new URL(url);
    if (target.protocol !== "file:") {
      return false;
    }
    const relativePath = relative(resolve(rendererDir), fileURLToPath(target));
    return relativePath !== "" && !relativePath.startsWith("..") && !isAbsolute(relativePath);
  } catch {
    return false;
  }
}
