import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/app.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final state = AppState(
    repository: const InstanceRepository(SecureKeyValueStore()),
    httpClient: http.Client(),
  );
  // Gespeicherte Instanzen werden im Hintergrund gelesen; bis dahin zeigt die App einen Ladeindikator.
  unawaited(state.start());
  runApp(OrcaApp(state: state));
}
