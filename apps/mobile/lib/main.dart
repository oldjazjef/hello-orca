import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/app.dart';
import 'package:orca_mobile/src/notifications/notification_controller.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';
import 'package:orca_mobile/src/session/language_preference.dart';
import 'package:orca_mobile/src/update/app_update.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  const store = SecureKeyValueStore();
  final httpClient = http.Client();
  final state = AppState(
    repository: const InstanceRepository(store),
    languagePreference: const LanguagePreferenceRepository(store),
    httpClient: httpClient,
    updateChecker: AppUpdateChecker(
      httpClient: httpClient,
      store: store,
      // Only Android has an APK on the release; iOS and the web build get no notice.
      enabled: !kIsWeb && defaultTargetPlatform == TargetPlatform.android,
    ),
  );
  final notifications = NotificationController(
    store: store,
    httpClient: httpClient,
  );
  // A tapped notification opens its chat; a cold start waits until the saved servers are read.
  notifications.tapped.addListener(() {
    final target = notifications.tapped.value;
    if (target != null) {
      notifications.tapped.value = null;
      unawaited(state.openTarget(target));
    }
  });
  // Saved instances are read in the background; until then the app shows a loading indicator.
  unawaited(state.start().then((_) => notifications.start()));
  runApp(OrcaApp(state: state, notifications: notifications));
}
