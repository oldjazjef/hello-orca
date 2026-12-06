/**
 * Prüft den `Origin`-Header einer WebSocket-Anfrage gegen Cross-Site-WebSocket-Hijacking: Browser senden den Header
 * immer und lassen sich die Cookies nicht von fremden Seiten abschneiden. Erlaubt ist der eigene Origin (gleicher Host
 * wie im `Host`-Header) oder die öffentliche Adresse der Instanz. Ohne `Origin` (kein Browser, z. B. Skripte) wird
 * nicht abgelehnt: Ohne Browser gibt es keinen fremden Seitenkontext, der ein Cookie mitschicken könnte.
 */
export function isAllowedOrigin(origin: string | undefined, hostHeader: string | undefined, publicOrigins: readonly string[]): boolean {
  if (origin === undefined) {
    return true;
  }
  if (!URL.canParse(origin)) {
    return false;
  }
  const parsed = new URL(origin);
  if (hostHeader !== undefined && parsed.host.toLowerCase() === hostHeader.toLowerCase()) {
    return true;
  }
  return publicOrigins.includes(parsed.origin);
}

/** Die Origins, die aus einer öffentlichen Adresse folgen (`https://orca.example.com/` oder nur der Hostname). */
export function originsOf(publicUrl: string | null | undefined): string[] {
  if (publicUrl === null || publicUrl === undefined || publicUrl.trim() === "") {
    return [];
  }
  const candidates = /^[a-z][a-z0-9+.-]*:\/\//i.test(publicUrl) ? [publicUrl] : [`https://${publicUrl}`, `http://${publicUrl}`];
  return candidates.filter((candidate) => URL.canParse(candidate)).map((candidate) => new URL(candidate).origin);
}
