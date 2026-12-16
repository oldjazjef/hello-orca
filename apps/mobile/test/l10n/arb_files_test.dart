import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// The ARB files are the translation source. Every language must have exactly the keys of the template
/// (`app_en.arb`), and no translation may be empty. Add a language by copying `app_en.arb` to `app_<code>.arb`
/// and listing it in `supportedAppLocales` (`lib/src/session/language_preference.dart`).
Map<String, Object?> _load(File file) =>
    jsonDecode(file.readAsStringSync()) as Map<String, Object?>;

Set<String> _messageKeys(Map<String, Object?> arb) =>
    arb.keys.where((key) => !key.startsWith('@')).toSet();

void main() {
  final directory = Directory('lib/l10n');
  final files =
      directory
          .listSync()
          .whereType<File>()
          .where((file) => file.path.endsWith('.arb'))
          .toList()
        ..sort((a, b) => a.path.compareTo(b.path));
  final template = File('lib/l10n/app_en.arb');

  test('the English template and the German translation exist', () {
    expect(template.existsSync(), isTrue);
    expect(File('lib/l10n/app_de.arb').existsSync(), isTrue);
  });

  test('app_en.arb and app_de.arb have identical message keys', () {
    final en = _messageKeys(_load(template));
    final de = _messageKeys(_load(File('lib/l10n/app_de.arb')));
    expect(en.difference(de), isEmpty, reason: 'missing in app_de.arb');
    expect(de.difference(en), isEmpty, reason: 'missing in app_en.arb');
  });

  for (final file in files) {
    final name = file.uri.pathSegments.last;

    test('$name has the same keys as the template', () {
      final expected = _messageKeys(_load(template));
      final actual = _messageKeys(_load(file));
      expect(expected.difference(actual), isEmpty, reason: 'missing keys');
      expect(actual.difference(expected), isEmpty, reason: 'extra keys');
    });

    test('$name has no empty values', () {
      final arb = _load(file);
      for (final key in _messageKeys(arb)) {
        final value = arb[key];
        expect(value, isA<String>(), reason: '$key must be a string');
        expect((value! as String).trim(), isNotEmpty, reason: '$key is empty');
      }
    });
  }
}
