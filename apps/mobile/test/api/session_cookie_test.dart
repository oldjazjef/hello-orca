import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/session_cookie.dart';

void main() {
  group('parseSessionCookie', () {
    test('liest den Wert aus einem Set-Cookie mit Attributen', () {
      expect(
        parseSessionCookie(
          'orca_session=abc123; Path=/; HttpOnly; SameSite=Lax; Expires=Wed, 21 Oct 2026 07:28:00 GMT',
        ),
        'abc123',
      );
    });

    test('findet das Cookie auch, wenn andere Cookies vorangehen (Komma-Verkettung)', () {
      expect(
        parseSessionCookie(
          'theme=dark; Path=/, orca_session=xyz; Path=/; HttpOnly',
        ),
        'xyz',
      );
    });

    test('liefert null ohne Header, ohne Cookie oder mit leerem Wert', () {
      expect(parseSessionCookie(null), isNull);
      expect(parseSessionCookie('theme=dark; Path=/'), isNull);
      expect(parseSessionCookie('orca_session=; Path=/'), isNull);
    });

    test('ignoriert Namen, die nur auf orca_session enden', () {
      expect(parseSessionCookie('x_orca_session=falsch; Path=/'), isNull);
    });
  });

  test('sessionCookieHeader baut den Cookie-Header', () {
    expect(sessionCookieHeader('abc'), 'orca_session=abc');
  });
}
