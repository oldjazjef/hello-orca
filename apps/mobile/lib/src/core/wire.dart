import 'dart:convert';

import 'package:orca_mobile/src/core/errors.dart';

final RegExp _uuidPattern = RegExp(
  r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
);

// Wie `z.iso.datetime()` ohne Offset: nur UTC mit `Z`, wie es `Date#toISOString` liefert.
final RegExp _isoPattern = RegExp(
  r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$',
);

/// Ob `value` eine UUID ist (`z.uuid()` im Server).
bool isUuid(String value) => _uuidPattern.hasMatch(value);

/// Ob `value` ein ISO-8601-Zeitstempel in UTC ist (`IsoTimestamp` im Server).
bool isIsoTimestamp(String value) =>
    _isoPattern.hasMatch(value) && DateTime.tryParse(value) != null;

/// Zeitstempel aus der API als UTC-`DateTime`. Vorher mit [isIsoTimestamp] prüfen.
DateTime parseIsoTimestamp(String value) => DateTime.parse(value).toUtc();

/// Liest einen JSON-Text. Ungültiges JSON wird zum [ApiFormatException].
Object? decodeJsonText(String text) {
  try {
    final Object? value = jsonDecode(text);
    return value;
  } on FormatException {
    throw const ApiFormatException(
      'Unerwartete Antwort des Servers (kein JSON).',
    );
  }
}

/// Ordnet einen Wert aus der API einem Enum zu. Unbekannte Werte sind ein Formfehler.
T enumFromWire<T extends Enum>(
  Iterable<T> values,
  String wire,
  String type,
  String Function(T value) wireOf,
) {
  for (final value in values) {
    if (wireOf(value) == wire) {
      return value;
    }
  }
  throw ApiFormatException.shape(type);
}
