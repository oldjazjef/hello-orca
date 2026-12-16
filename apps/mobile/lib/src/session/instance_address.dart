/// Why an input is not a valid instance address.
enum InstanceAddressError {
  /// The input is empty.
  empty,

  /// Not a http(s) address with a host.
  invalid,

  /// Credentials, a query or a fragment are present.
  forbiddenParts,

  /// An invite link without a token.
  missingToken,
}

/// Thrown by [InstanceAddress.parse]; the UI shows a localized text for [error].
class InstanceAddressException extends FormatException {
  const InstanceAddressException(this.error, String message) : super(message);

  final InstanceAddressError error;
}

final RegExp _schemePattern = RegExp(r'^[a-zA-Z][a-zA-Z0-9+.\-]*://');

/// Address of a hello-orca instance as the user enters it (FR-MOB-02).
///
/// Accepts `orca.example.com`, `https://orca.example.com/` or an invite link like
/// `https://orca.example.com/invite/<token>`. An invite link yields the instance and the token; the app does not
/// accept the invitation itself, the user signs in or registers through the web app.
class InstanceAddress {
  const InstanceAddress({required this.baseUrl, this.inviteToken});

  /// Reads the input. Throws [InstanceAddressException] if it is not an instance address.
  factory InstanceAddress.parse(String input) {
    final trimmed = input.trim();
    if (trimmed.isEmpty) {
      throw const InstanceAddressException(
        InstanceAddressError.empty,
        'Please enter the server address.',
      );
    }
    final withScheme = _schemePattern.hasMatch(trimmed)
        ? trimmed
        : 'https://$trimmed';
    final uri = Uri.tryParse(withScheme);
    if (uri == null ||
        (uri.scheme != 'https' && uri.scheme != 'http') ||
        uri.host.isEmpty) {
      throw const InstanceAddressException(
        InstanceAddressError.invalid,
        'Please enter a valid address, e.g. orca.example.com.',
      );
    }
    if (uri.hasQuery || uri.hasFragment || uri.userInfo.isNotEmpty) {
      throw const InstanceAddressException(
        InstanceAddressError.forbiddenParts,
        'The address must not contain credentials, query or fragment.',
      );
    }

    final segments = uri.pathSegments
        .where((segment) => segment.isNotEmpty)
        .toList();
    final inviteIndex = segments.indexOf('invite');
    String? token;
    var baseSegments = segments;
    if (inviteIndex >= 0) {
      if (inviteIndex + 1 >= segments.length) {
        throw const InstanceAddressException(
          InstanceAddressError.missingToken,
          'The invite link contains no token.',
        );
      }
      token = segments[inviteIndex + 1];
      baseSegments = segments.sublist(0, inviteIndex);
    }
    final baseUrl = Uri(
      scheme: uri.scheme,
      host: uri.host,
      port: uri.hasPort ? uri.port : null,
      path: baseSegments.isEmpty ? null : '/${baseSegments.join('/')}',
    );
    return InstanceAddress(baseUrl: baseUrl, inviteToken: token);
  }

  /// Origin with the optional path of the instance, without `/api` and without a trailing slash.
  final Uri baseUrl;

  /// Token from an invite link, otherwise `null`.
  final String? inviteToken;

  /// Short name for lists, e.g. `orca.example.com`.
  String get label =>
      baseUrl.hasPort ? '${baseUrl.host}:${baseUrl.port}' : baseUrl.host;
}
