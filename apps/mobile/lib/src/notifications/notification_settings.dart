import 'dart:convert';

import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';

/// What the app can notify about: the reasons a chat waits on a human, plus finished work.
enum NotifyEvent {
  question,
  login,
  plan,
  approval,
  conflict,
  knowledge,

  /// A chat that was working has no open job any more.
  done;

  /// The event for a reason a chat waits on a human.
  static NotifyEvent ofReason(AttentionReason reason) => switch (reason) {
    AttentionReason.question => question,
    AttentionReason.login => login,
    AttentionReason.plan => plan,
    AttentionReason.approval => approval,
    AttentionReason.conflict => conflict,
    AttentionReason.knowledge => knowledge,
  };
}

/// Settings of the notifications of this device (not synced). Off until the person turns them on.
class NotificationSettings {
  const NotificationSettings({
    this.enabled = false,
    this.events = defaultEvents,
    this.mutedProjectIds = const <String>{},
  });

  factory NotificationSettings.fromJson(Object? json) => switch (json) {
    {
      'enabled': bool enabled,
      'events': List<Object?> events,
      'mutedProjects': List<Object?> muted,
    } =>
      NotificationSettings(
        enabled: enabled,
        events: {
          for (final name in events)
            for (final event in NotifyEvent.values)
              if (event.name == name) event,
        },
        mutedProjectIds: {
          for (final id in muted)
            if (id is String) id,
        },
      ),
    _ => const NotificationSettings(),
  };

  /// Everything that waits on a human; «done» is opt-in because it is the noisiest.
  static const Set<NotifyEvent> defaultEvents = {
    NotifyEvent.question,
    NotifyEvent.login,
    NotifyEvent.plan,
    NotifyEvent.approval,
    NotifyEvent.conflict,
    NotifyEvent.knowledge,
  };

  final bool enabled;
  final Set<NotifyEvent> events;
  final Set<String> mutedProjectIds;

  NotificationSettings copyWith({
    bool? enabled,
    Set<NotifyEvent>? events,
    Set<String>? mutedProjectIds,
  }) => NotificationSettings(
    enabled: enabled ?? this.enabled,
    events: events ?? this.events,
    mutedProjectIds: mutedProjectIds ?? this.mutedProjectIds,
  );

  /// Whether [event] in [projectId] is to be notified about.
  bool wants(NotifyEvent event, String projectId) =>
      enabled && events.contains(event) && !mutedProjectIds.contains(projectId);

  Map<String, Object?> toJson() => {
    'enabled': enabled,
    'events': [for (final event in events) event.name],
    'mutedProjects': mutedProjectIds.toList(),
  };
}

/// Stores [NotificationSettings]; readable from the background isolate too.
class NotificationSettingsRepository {
  const NotificationSettingsRepository(this._store);

  static const String storageKey = 'orca.notifications.v1';

  final KeyValueStore _store;

  Future<NotificationSettings> load() async {
    final raw = await _store.read(storageKey);
    if (raw == null) {
      return const NotificationSettings();
    }
    try {
      return NotificationSettings.fromJson(jsonDecode(raw));
    } on FormatException {
      return const NotificationSettings();
    }
  }

  Future<void> save(NotificationSettings settings) =>
      _store.write(storageKey, jsonEncode(settings.toJson()));
}
