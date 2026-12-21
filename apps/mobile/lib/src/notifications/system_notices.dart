import 'dart:async';
import 'dart:ui' show Locale, PlatformDispatcher;

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/notifications/attention_checker.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';
import 'package:orca_mobile/src/notifications/notification_target.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';
import 'package:orca_mobile/src/session/language_preference.dart';

/// Whether this build can show system notifications (Android only for now).
bool get systemNoticesSupported =>
    !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

const String _channelId = 'waiting';

/// System notifications through `flutter_local_notifications`. Usable in the app and in the background task.
class SystemNotices implements NoticeSink {
  SystemNotices(this._store);

  final KeyValueStore _store;
  static final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  static bool _ready = false;

  /// Sets the plugin up. [onTap] gets the target of a tapped notification (only in the app; the background task
  /// passes none). Safe to call again.
  static Future<void> initialize({
    void Function(NotificationTarget target)? onTap,
  }) async {
    if (!systemNoticesSupported) {
      return;
    }
    await _plugin.initialize(
      settings: const InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
      ),
      onDidReceiveNotificationResponse: (response) {
        final target = NotificationTarget.tryParse(response.payload);
        if (target != null) {
          onTap?.call(target);
        }
      },
    );
    _ready = true;
  }

  /// The notification that started the app, if any.
  static Future<NotificationTarget?> launchTarget() async {
    if (!systemNoticesSupported) {
      return null;
    }
    final details = await _plugin.getNotificationAppLaunchDetails();
    if (details == null || !details.didNotificationLaunchApp) {
      return null;
    }
    return NotificationTarget.tryParse(details.notificationResponse?.payload);
  }

  /// Asks for the notification permission (Android 13+); `true` if notifications may be shown.
  static Future<bool> requestPermission() async {
    if (!systemNoticesSupported) {
      return false;
    }
    final android = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    return await android?.requestNotificationsPermission() ?? false;
  }

  @override
  Future<void> show(List<NoticeToShow> notices) async {
    if (!_ready) {
      return;
    }
    final locale =
        await LanguagePreferenceRepository(_store).load() ??
        PlatformDispatcher.instance.locale;
    final l10n = lookupAppLocalizations(_supported(locale));
    final details = NotificationDetails(
      android: AndroidNotificationDetails(
        _channelId,
        l10n.notifyChannelName,
        channelDescription: l10n.notifyChannelDescription,
        importance: Importance.high,
        priority: Priority.high,
      ),
    );
    for (final notice in notices) {
      final chat = notice.chatTitle;
      await _plugin.show(
        id: _idOf(notice),
        title: _title(l10n, notice.event),
        body: chat == null
            ? notice.projectName
            : l10n.notifyBodyChat(notice.projectName, chat),
        notificationDetails: details,
        payload: notice.target.toPayload(),
      );
    }
  }

  /// Removes the notifications of a chat (it was opened).
  static Future<void> clearAll() async {
    if (_ready) {
      await _plugin.cancelAll();
    }
  }
}

Locale _supported(Locale locale) => supportedAppLocales.firstWhere(
  (supported) => supported.languageCode == locale.languageCode,
  orElse: () => supportedAppLocales.first,
);

/// One notification per chat and kind; a repeated one replaces the earlier.
int _idOf(NoticeToShow notice) =>
    Object.hash(
      notice.target.instanceId,
      notice.target.projectId,
      notice.target.chatId,
      notice.event,
    ) &
    0x7fffffff;

String _title(AppLocalizations l10n, NotifyEvent event) => switch (event) {
  NotifyEvent.question => l10n.notifyTitleQuestion,
  NotifyEvent.login => l10n.notifyTitleLogin,
  NotifyEvent.plan => l10n.notifyTitlePlan,
  NotifyEvent.approval => l10n.notifyTitleApproval,
  NotifyEvent.conflict => l10n.notifyTitleConflict,
  NotifyEvent.knowledge => l10n.notifyTitleKnowledge,
  NotifyEvent.done => l10n.notifyTitleDone,
};
