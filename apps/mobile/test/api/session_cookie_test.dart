import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/session_cookie.dart';

void main() {
  group('parseSessionCookie', () {
    test('reads the value from a Set-Cookie with attributes', () {
      expect(
        parseSessionCookie(
          'orca_session=abc123; Path=/; HttpOnly; SameSite=Lax; Expires=Wed, 21 Oct 2026 07:28:00 GMT',
        ),
        'abc123',
      );
    });

    test(
      'finds the cookie even if other cookies come first (comma-joined)',
      () {
        expect(
          parseSessionCookie(
            'theme=dark; Path=/, orca_session=xyz; Path=/; HttpOnly',
          ),
          'xyz',
        );
      },
    );

    test('returns null without a header, without the cookie or with an empty value', () {
      expect(parseSessionCookie(null), isNull);
      expect(parseSessionCookie('theme=dark; Path=/'), isNull);
      expect(parseSessionCookie('orca_session=; Path=/'), isNull);
    });

    test('ignores names that merely end in orca_session', () {
      expect(parseSessionCookie('x_orca_session=falsch; Path=/'), isNull);
    });
  });

  test('sessionCookieHeader builds the Cookie header', () {
    expect(sessionCookieHeader('abc'), 'orca_session=abc');
  });
}
