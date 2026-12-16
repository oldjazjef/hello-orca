/**
 * Checks the `Origin` header of a WebSocket request against cross-site WebSocket hijacking: browsers always send the header
 * and do not let foreign pages strip the cookies. Allowed is the own origin (same host
 * as in the `Host` header) or the instance's public address. Without `Origin` (no browser, e.g. scripts) the request is
 * not rejected: without a browser there is no foreign page context that could send a cookie along.
 */
export function isAllowedOrigin(origin: string | undefined, hostHeader: string | undefined, publicOrigins: readonly string[]): boolean {
  if (origin === undefined) {
    return true;
  }
  if (!URL.canParse(origin)) {
    return false;
  }
  const parsed = new URL(origin);
  if (parsed.host.toLowerCase() === hostHeader?.toLowerCase()) {
    return true;
  }
  return publicOrigins.includes(parsed.origin);
}

/** The origins that follow from a public address (`https://orca.example.com/` or only the host name). */
export function originsOf(publicUrl: string | null | undefined): string[] {
  if (publicUrl === null || publicUrl === undefined || publicUrl.trim() === "") {
    return [];
  }
  const candidates = /^[a-z][a-z0-9+.-]*:\/\//i.test(publicUrl) ? [publicUrl] : [`https://${publicUrl}`, `http://${publicUrl}`];
  return candidates.filter((candidate) => URL.canParse(candidate)).map((candidate) => new URL(candidate).origin);
}
