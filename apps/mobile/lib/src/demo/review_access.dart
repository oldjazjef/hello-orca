import 'dart:convert';

/// Sign-in data for store reviewers, set at build time from the GitHub secrets `ORCA_REVIEW_EMAIL` and
/// `ORCA_REVIEW_PASSWORD` (`--dart-define`). Without them (local builds) the demo mode cannot be reached.
///
/// The values end up in the app binary and can be read from it. That is harmless: the demo mode works entirely in
/// memory on the device and reaches no server or account.
class ReviewAccess {
  const ReviewAccess({required this.email, required this.password});

  /// The access compiled into this build.
  static const ReviewAccess compiled = ReviewAccess(
    email: String.fromEnvironment('ORCA_REVIEW_EMAIL'),
    password: String.fromEnvironment('ORCA_REVIEW_PASSWORD'),
  );

  final String email;
  final String password;

  /// Whether this build has a review access at all.
  bool get isConfigured => email.trim().isNotEmpty && password.isNotEmpty;

  /// Whether [email] and [password] are the review access. The email ignores case and surrounding spaces; both
  /// comparisons take the same time whatever the position of a difference.
  bool matches(String email, String password) {
    if (!isConfigured) {
      return false;
    }
    final emailMatches = constantTimeEquals(
      email.trim().toLowerCase(),
      this.email.trim().toLowerCase(),
    );
    final passwordMatches = constantTimeEquals(password, this.password);
    return emailMatches & passwordMatches;
  }
}

/// Compares two strings in time that depends only on their lengths, not on where they differ.
bool constantTimeEquals(String a, String b) {
  final left = utf8.encode(a);
  final right = utf8.encode(b);
  var difference = left.length ^ right.length;
  final length = left.length > right.length ? left.length : right.length;
  for (var index = 0; index < length; index++) {
    final x = index < left.length ? left[index] : 0;
    final y = index < right.length ? right[index] : 0;
    difference |= x ^ y;
  }
  return difference == 0;
}
