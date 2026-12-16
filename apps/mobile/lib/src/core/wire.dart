import 'dart:convert';

import 'package:orca_mobile/src/core/errors.dart';

final RegExp _uuidPattern = RegExp(
  r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
);

// Like `z.iso.datetime()` without offset: UTC only, with `Z`, as `Date#toISOString` returns it.
final RegExp _isoPattern = RegExp(
  r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$',
);

/// Whether `value` is a UUID (`z.uuid()` on the server).
bool isUuid(String value) => _uuidPattern.hasMatch(value);

/// Whether `value` is an ISO-8601 timestamp in UTC (`IsoTimestamp` on the server).
bool isIsoTimestamp(String value) =>
    _isoPattern.hasMatch(value) && DateTime.tryParse(value) != null;

/// Timestamp from the API as UTC `DateTime`. Check with [isIsoTimestamp] first.
DateTime parseIsoTimestamp(String value) => DateTime.parse(value).toUtc();

/// Reads a JSON text. Invalid JSON becomes an [ApiFormatException].
Object? decodeJsonText(String text) {
  try {
    final Object? value = jsonDecode(text);
    return value;
  } on FormatException {
    throw const ApiFormatException(
      'Unexpected response from the server (not JSON).',
      code: OrcaErrorCode.notJson,
    );
  }
}

/// Maps a value from the API to an enum. Unknown values are a format error.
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
