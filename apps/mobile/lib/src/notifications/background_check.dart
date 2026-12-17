import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/notifications/attention_checker.dart';
import 'package:orca_mobile/src/notifications/system_notices.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';
import 'package:workmanager/workmanager.dart';

const String _taskName = 'orca-attention-check';
const String _uniqueName = 'orca-attention-check';

/// Entry point of the background task (own isolate): one check, notifications for what is new.
@pragma('vm:entry-point')
void notificationCallbackDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    WidgetsFlutterBinding.ensureInitialized();
    const store = SecureKeyValueStore();
    final client = http.Client();
    try {
      await SystemNotices.initialize();
      await AttentionChecker(
        store: store,
        httpClient: client,
        sink: SystemNotices(store),
      ).check();
    } finally {
      client.close();
    }
    // A failed check is simply repeated at the next run; retrying sooner would only cost battery.
    return true;
  });
}

/// Starts or stops the periodic background check (Android's minimum interval: 15 minutes).
Future<void> scheduleBackgroundCheck({required bool enabled}) async {
  if (!systemNoticesSupported) {
    return;
  }
  final manager = Workmanager();
  await manager.initialize(notificationCallbackDispatcher);
  if (enabled) {
    await manager.registerPeriodicTask(
      _uniqueName,
      _taskName,
      frequency: const Duration(minutes: 15),
      constraints: Constraints(networkType: NetworkType.connected),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.keep,
    );
  } else {
    await manager.cancelByUniqueName(_uniqueName);
  }
}
