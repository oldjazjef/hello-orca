import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/session/language_preference.dart';

import '../support/memory_key_value_store.dart';

void main() {
  test('no stored value follows the device language', () async {
    final repository = LanguagePreferenceRepository(MemoryKeyValueStore());
    expect(await repository.load(), isNull);
  });

  test('stores and restores a supported language', () async {
    final store = MemoryKeyValueStore();
    final repository = LanguagePreferenceRepository(store);
    await repository.save(const Locale('de'));
    expect(await repository.load(), const Locale('de'));
    await repository.save(const Locale('en'));
    expect(await repository.load(), const Locale('en'));
  });

  test('saving null removes the choice', () async {
    final store = MemoryKeyValueStore();
    final repository = LanguagePreferenceRepository(store);
    await repository.save(const Locale('de'));
    await repository.save(null);
    expect(store.values, isEmpty);
    expect(await repository.load(), isNull);
  });

  test('an unsupported stored value is ignored', () async {
    final store = MemoryKeyValueStore()
      ..values[LanguagePreferenceRepository.storageKey] = 'fr';
    expect(await LanguagePreferenceRepository(store).load(), isNull);
  });
}
