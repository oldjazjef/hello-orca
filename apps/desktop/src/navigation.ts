import { pathToFileURL } from "node:url";

/** Liegt `url` auf derselben Origin wie der Orca-Server? */
export function isAppUrl(url: string, serverOrigin: string): boolean {
  try {
    const origin = new URL(serverOrigin).origin;
    return origin !== "null" && new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** Ist `url` eine http(s)-Adresse, die ausserhalb der App im Browser geöffnet werden darf? */
export function isExternalHttpUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** Ist `url` eine Datei aus dem Renderer-Verzeichnis (Einstellungs- und Offline-Seite)? */
export function isLocalRendererUrl(url: string, rendererDir: string): boolean {
  try {
    const target = new URL(url);
    if (target.protocol !== "file:") {
      return false;
    }
    const base = pathToFileURL(rendererDir.endsWith("/") ? rendererDir : `${rendererDir}/`);
    return target.href.startsWith(base.href);
  } catch {
    return false;
  }
}
