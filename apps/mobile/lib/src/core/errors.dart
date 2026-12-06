/// Fehler der App. Alle Fehler aus der API laufen in diese Typen, damit die Oberfläche sie einheitlich anzeigen kann.
class OrcaException implements Exception {
  const OrcaException(this.message);

  /// Meldung für den Benutzer (deutsch, Schweizer Schreibweise).
  final String message;

  @override
  String toString() => message;
}

/// Eine Antwort des Servers hat nicht die erwartete Form (fehlendes Feld, falscher Typ, unbekannter Wert).
class ApiFormatException extends OrcaException {
  const ApiFormatException(super.message);

  /// Kurzform: Die Antwort konnte nicht als `type` gelesen werden.
  ApiFormatException.shape(String type)
    : this('Unerwartete Antwort des Servers ($type).');
}

/// Der Server hat mit einem HTTP-Fehler geantwortet (4xx oder 5xx).
class ApiHttpException extends OrcaException {
  const ApiHttpException(this.statusCode, String message) : super(message);

  final int statusCode;
}

/// Keine gültige Session (HTTP 401): Der Benutzer muss sich erneut anmelden.
class ApiUnauthorizedException extends ApiHttpException {
  const ApiUnauthorizedException(String message) : super(401, message);
}

/// Die Instanz ist nicht erreichbar (kein Netz, Zeitüberschreitung, falsche Adresse).
class ApiNetworkException extends OrcaException {
  const ApiNetworkException(super.message);
}
