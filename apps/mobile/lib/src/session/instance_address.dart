/// Adresse einer hello-orca-Instanz, wie der Benutzer sie eingibt (FR-MOB-02).
///
/// Akzeptiert `orca.example.com`, `https://orca.example.com/` oder einen Einladungslink wie
/// `https://orca.example.com/invite/<token>`. Ein Einladungslink liefert die Instanz und das Token; die App nimmt die
/// Einladung nicht selbst an, der Benutzer meldet sich an oder registriert sich über die Webapp.
final RegExp _schemePattern = RegExp(r'^[a-zA-Z][a-zA-Z0-9+.\-]*://');

class InstanceAddress {
  const InstanceAddress({required this.baseUrl, this.inviteToken});

  /// Liest die Eingabe. Wirft [FormatException] mit deutscher Meldung, wenn sie keine Instanz-Adresse ist.
  factory InstanceAddress.parse(String input) {
    final trimmed = input.trim();
    if (trimmed.isEmpty) {
      throw const FormatException('Bitte die Adresse der Instanz eingeben.');
    }
    final withScheme = _schemePattern.hasMatch(trimmed)
        ? trimmed
        : 'https://$trimmed';
    final uri = Uri.tryParse(withScheme);
    if (uri == null ||
        (uri.scheme != 'https' && uri.scheme != 'http') ||
        uri.host.isEmpty) {
      throw const FormatException(
        'Bitte eine gültige Adresse eingeben, z. B. orca.example.com.',
      );
    }
    if (uri.hasQuery || uri.hasFragment || uri.userInfo.isNotEmpty) {
      throw const FormatException(
        'Die Adresse darf keine Zugangsdaten, Abfragen oder Anker enthalten.',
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
        throw const FormatException('Der Einladungslink enthält kein Token.');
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

  /// Origin mit optionalem Pfad der Instanz, ohne `/api` und ohne abschliessenden Schrägstrich.
  final Uri baseUrl;

  /// Token aus einem Einladungslink, sonst `null`.
  final String? inviteToken;

  /// Kurze Bezeichnung für Listen, z. B. `orca.example.com`.
  String get label =>
      baseUrl.hasPort ? '${baseUrl.host}:${baseUrl.port}' : baseUrl.host;
}
