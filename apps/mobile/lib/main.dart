import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/app.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';
import 'package:orca_mobile/src/session/key_value_store.dart';
import 'package:orca_mobile/src/session/language_preference.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  const store = SecureKeyValueStore();
  final state = AppState(
    repository: const InstanceRepository(store),
    languagePreference: const LanguagePreferenceRepository(store),
    httpClient: http.Client(),
  );
  // Saved instances are read in the background; until then the app shows a loading indicator.
  unawaited(state.start());
  runApp(OrcaApp(state: state));
}
