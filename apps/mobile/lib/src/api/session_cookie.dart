/// Name des Session-Cookies des Servers (`SESSION_COOKIE_NAME`).
const String sessionCookieName = 'orca_session';

final RegExp _setCookiePattern = RegExp(
  '(?:^|[,;\\s])$sessionCookieName=([^;,\\s]+)',
);

/// Liest den Wert von `orca_session` aus dem `Set-Cookie`-Header einer Antwort. `null`, wenn keiner da ist.
///
/// Mehrere `Set-Cookie`-Werte werden von `package:http` mit Komma zusammengefügt; das Datum im Attribut
/// `Expires` enthält ebenfalls Kommas, deshalb wird nur der Name-Wert-Teil ausgewertet.
String? parseSessionCookie(String? setCookieHeader) {
  if (setCookieHeader == null) {
    return null;
  }
  final value = _setCookiePattern.firstMatch(setCookieHeader)?.group(1);
  return value == null || value.isEmpty ? null : value;
}

/// Der `Cookie`-Header für eine Anfrage mit dem Session-Cookie.
String sessionCookieHeader(String value) => '$sessionCookieName=$value';
