import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/demo/review_access.dart';

void main() {
  const access = ReviewAccess(
    email: 'Review@Example.org',
    password: 'Secret-Review-1',
  );

  test('matches the review login, email without case and spaces', () {
    expect(access.matches(' review@example.ORG ', 'Secret-Review-1'), isTrue);
  });

  test('rejects a wrong password or email', () {
    expect(access.matches('review@example.org', 'secret-review-1'), isFalse);
    expect(access.matches('other@example.org', 'Secret-Review-1'), isFalse);
    expect(access.matches('review@example.org', ''), isFalse);
  });

  test('without build values the demo mode can never be reached', () {
    const empty = ReviewAccess(email: '', password: '');
    expect(empty.isConfigured, isFalse);
    expect(empty.matches('', ''), isFalse);
  });

  test('constantTimeEquals compares whole strings', () {
    expect(constantTimeEquals('abc', 'abc'), isTrue);
    expect(constantTimeEquals('abc', 'abd'), isFalse);
    expect(constantTimeEquals('abc', 'abcd'), isFalse);
    expect(constantTimeEquals('', ''), isTrue);
    expect(constantTimeEquals('ä', 'a'), isFalse);
  });
}
