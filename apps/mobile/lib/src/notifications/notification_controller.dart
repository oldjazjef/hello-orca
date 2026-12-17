import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/notifications/attention_checker.dart';
import 'package:orca_mobile/src/notifications/background_check.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';
import 'package:orca_mobile/src/notifications/notification_target.dart';
import 'package:orca_mobile/src/notifications/system_notices.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';

/// Result of turning notifications on.
enum EnableResult { enabled, permissionDenied }

/// Settings and checks of the notifications while the app lives; the background task covers the rest.
///
/// While the app is open the server is asked every [foregroundInterval] (the screens update live, so nothing is shown
/// then, only remembered). In the background the system runs the check about every 15 minutes.
class NotificationController extends ChangeNotifier
    with WidgetsBindingObserver {
  NotificationController({
    required this.store,
    required this.httpClient,
    this.foregroundInterval = const Duration(minutes: 1),
    NoticeSink? sink,
  }) : _repository = NotificationSettingsRepository(store),
       _checker = AttentionChecker(
         store: store,
         httpClient: httpClient,
         sink: sink ?? SystemNotices(store),
       );

  final KeyValueStore store;
  final http.Client httpClient;
  final Duration foregroundInterval;
  final NotificationSettingsRepository _repository;
  final AttentionChecker _checker;

  NotificationSettings _settings = const NotificationSettings();
  Timer? _timer;
  bool _foreground = true;

  /// A tapped notification waits here until the home screen opens it.
  final ValueNotifier<NotificationTarget?> tapped =
      ValueNotifier<NotificationTarget?>(null);

  NotificationSettings get settings => _settings;

  /// Whether this build shows system notifications at all.
  bool get supported => systemNoticesSupported;

  Future<void> start() async {
    if (!supported) {
      return;
    }
    _settings = await _repository.load();
    notifyListeners();
    await SystemNotices.initialize(onTap: (target) => tapped.value = target);
    tapped.value ??= await SystemNotices.launchTarget();
    WidgetsBinding.instance.addObserver(this);
    await scheduleBackgroundCheck(enabled: _settings.enabled);
    _startTimer();
  }

  /// Turns notifications on (asks for the permission first) or off.
  Future<EnableResult> setEnabled(bool enabled) async {
    if (enabled && !await SystemNotices.requestPermission()) {
      return EnableResult.permissionDenied;
    }
    await _save(_settings.copyWith(enabled: enabled));
    await scheduleBackgroundCheck(enabled: enabled);
    if (enabled) {
      // Remembers what is waiting right now, so that only new things are announced.
      unawaited(_checker.check(notify: false));
    }
    return EnableResult.enabled;
  }

  Future<void> setEvent(NotifyEvent event, {required bool on}) => _save(
    _settings.copyWith(
      events: {
        for (final candidate in NotifyEvent.values)
          if (candidate == event ? on : _settings.events.contains(candidate))
            candidate,
      },
    ),
  );

  Future<void> setProject(String projectId, {required bool on}) => _save(
    _settings.copyWith(
      mutedProjectIds: {
        ..._settings.mutedProjectIds.where((id) => id != projectId),
        if (!on) projectId,
      },
    ),
  );

  Future<void> _save(NotificationSettings settings) async {
    _settings = settings;
    notifyListeners();
    await _repository.save(settings);
  }

  void _startTimer() {
    _timer?.cancel();
    _timer = Timer.periodic(foregroundInterval, (_) => _check());
  }

  void _check() {
    if (_settings.enabled) {
      // In the foreground the screens show everything live: only remember, do not notify.
      unawaited(_checker.check(notify: !_foreground));
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground) {
      unawaited(SystemNotices.clearAll());
      _check();
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    tapped.dispose();
    super.dispose();
  }
}
