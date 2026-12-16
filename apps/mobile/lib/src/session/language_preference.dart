import 'dart:ui' show Locale;

import 'package:orca_mobile/src/session/key_value_store.dart';

/// Languages the app is translated into (keep in sync with `lib/l10n/app_*.arb`).
const List<Locale> supportedAppLocales = <Locale>[Locale('en'), Locale('de')];

/// Stores the language chosen by the user. No stored value means "follow the device language".
class LanguagePreferenceRepository {
  const LanguagePreferenceRepository(this._store);

  static const String storageKey = 'orca.language.v1';

  final KeyValueStore _store;

  /// The stored language, or `null` for the device language (also for an unknown stored value).
  Future<Locale?> load() async {
    final raw = await _store.read(storageKey);
    for (final locale in supportedAppLocales) {
      if (locale.languageCode == raw) {
        return locale;
      }
    }
    return null;
  }

  /// Stores [locale]; `null` removes the choice (device language).
  Future<void> save(Locale? locale) => locale == null
      ? _store.delete(storageKey)
      : _store.write(storageKey, locale.languageCode);
}
