/// Name of the server's session cookie (`SESSION_COOKIE_NAME`).
const String sessionCookieName = 'orca_session';

final RegExp _setCookiePattern = RegExp(
  '(?:^|[,;\\s])$sessionCookieName=([^;,\\s]+)',
);

/// Reads the value of `orca_session` from the `Set-Cookie` header of a response. `null` if there is none.
///
/// `package:http` joins several `Set-Cookie` values with a comma; the date in the attribute
/// `Expires` also contains commas, so only the name-value part is evaluated.
String? parseSessionCookie(String? setCookieHeader) {
  if (setCookieHeader == null) {
    return null;
  }
  final value = _setCookiePattern.firstMatch(setCookieHeader)?.group(1);
  return value == null || value.isEmpty ? null : value;
}

/// The `Cookie` header for a request with the session cookie.
String sessionCookieHeader(String value) => '$sessionCookieName=$value';
