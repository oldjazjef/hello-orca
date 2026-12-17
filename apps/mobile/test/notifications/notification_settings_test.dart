import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';

import '../support/memory_key_value_store.dart';

void main() {
  test('off by default, everything but «done» on once enabled', () async {
    final repository = NotificationSettingsRepository(MemoryKeyValueStore());
    final settings = await repository.load();
    expect(settings.enabled, isFalse);
    expect(settings.events, NotificationSettings.defaultEvents);
    expect(settings.events.contains(NotifyEvent.done), isFalse);
  });

  test('stores and restores', () async {
    final repository = NotificationSettingsRepository(MemoryKeyValueStore());
    await repository.save(
      const NotificationSettings(
        enabled: true,
        events: {NotifyEvent.done},
        mutedProjectIds: {'p'},
      ),
    );
    final loaded = await repository.load();
    expect(loaded.enabled, isTrue);
    expect(loaded.events, {NotifyEvent.done});
    expect(loaded.mutedProjectIds, {'p'});
  });

  test('damaged storage falls back to the defaults', () async {
    final store = MemoryKeyValueStore()
      ..values[NotificationSettingsRepository.storageKey] = '{oops';
    expect(
      (await NotificationSettingsRepository(store).load()).enabled,
      isFalse,
    );
  });
}
