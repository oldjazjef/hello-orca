import 'dart:ui' show Locale;

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/demo/demo_backend.dart';
import 'package:orca_mobile/src/demo/review_access.dart';
import 'package:orca_mobile/src/notifications/notification_target.dart';
import 'package:orca_mobile/src/realtime/live_connection.dart';
import 'package:orca_mobile/src/realtime/platform_connector.dart';
import 'package:orca_mobile/src/session/instance_address.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';
import 'package:orca_mobile/src/session/language_preference.dart';
import 'package:orca_mobile/src/update/app_update.dart';

/// Sign-in state.
enum AppStatus {
  /// Saved instances are being read and the session is being checked.
  loading,

  /// No valid session for the active instance: sign-in form.
  signedOut,

  /// Signed in, [AppState.api] is usable.
  signedIn,

  /// The active instance is not reachable; the session stays stored.
  unreachable,
}

/// Application state: saved instances, active instance, sign-in (FR-MOB-02) and the chosen language.
class AppState extends ChangeNotifier {
  AppState({
    required this.repository,
    required this.httpClient,
    this.newInstanceId = _defaultInstanceId,
    this.languagePreference,
    this.updateChecker,
    this.reviewAccess = ReviewAccess.compiled,
    DemoBackend Function()? newDemoBackend,
  }) : _newDemoBackend = newDemoBackend ?? DemoBackend.new;

  /// Update notice for the APK; `null` in tests and where there is no APK.
  final AppUpdateChecker? updateChecker;

  final InstanceRepository repository;
  final http.Client httpClient;

  /// Where the chosen language is stored; `null` keeps the choice in memory only (tests).
  final LanguagePreferenceRepository? languagePreference;

  /// Creates the ID of a new instance (fixed in tests).
  final String Function() newInstanceId;

  /// The review login for the app stores (set at build time); signing in with it starts the demo mode.
  final ReviewAccess reviewAccess;
  final DemoBackend Function() _newDemoBackend;
  DemoBackend? _demo;

  AppStatus _status = AppStatus.loading;
  InstanceCatalog _catalog = InstanceCatalog.empty;
  OrcaApiClient? _api;
  UserProfile? _user;
  OrcaException? _error;
  Locale? _locale;

  AppStatus get status => _status;
  List<SavedInstance> get instances => _catalog.instances;
  SavedInstance? get activeInstance => _catalog.active;
  OrcaApiClient? get api => _api;
  UserProfile? get user => _user;

  /// `true` while the demo mode runs: all data is simulated in memory, nothing goes to a server.
  bool get isDemo => _demo != null;

  /// Opens the live connection: to the server, or to the simulation in demo mode.
  LiveConnector get liveConnector => _demo?.connect ?? connectLive;

  /// Whether these credentials are the review login of the app stores.
  bool isReviewLogin({required String email, required String password}) =>
      reviewAccess.matches(email, password);

  /// Starts the demo mode: a simulated hello-orca in memory, without any server connection. Nothing is saved.
  Future<void> signInDemo() async {
    _demo?.close();
    final backend = _newDemoBackend();
    _demo = backend;
    final client = OrcaApiClient(
      baseUrl: demoBaseUrl,
      httpClient: backend,
      sessionCookie: demoSession,
    );
    _api = client;
    _user = await client.me();
    _error = null;
    _setStatus(AppStatus.signedIn);
  }

  /// A chat to open as soon as the home screen is there (a notification was tapped).
  final ValueNotifier<NotificationTarget?> pendingTarget =
      ValueNotifier<NotificationTarget?>(null);

  /// Opens the chat of a tapped notification: switches to its server first if another one is active.
  Future<void> openTarget(NotificationTarget target) async {
    if (_demo != null || _catalog.byId(target.instanceId) == null) {
      return;
    }
    if (_catalog.activeId != target.instanceId) {
      await switchTo(target.instanceId);
    }
    if (_status == AppStatus.signedIn) {
      pendingTarget.value = target;
    }
  }

  /// Error for the state [AppStatus.unreachable]; otherwise `null`.
  OrcaException? get error => _error;

  /// The language chosen by the user; `null` follows the device language.
  Locale? get locale => _locale;

  /// Chooses the app language and stores it; `null` follows the device language.
  Future<void> setLocale(Locale? locale) async {
    _locale = locale;
    notifyListeners();
    await languagePreference?.save(locale);
  }

  /// Reads the chosen language and the saved instances and checks the session of the active one.
  Future<void> start() async {
    _locale = await languagePreference?.load();
    _catalog = await repository.load();
    await _activateCurrent();
  }

  /// Repeats the check of the active instance (e.g. after a network error).
  Future<void> retry() => _activateCurrent();

  /// Signs in, stores the instance with its cookie and makes it active. Throws [OrcaException] on errors.
  Future<void> signIn({
    required InstanceAddress address,
    required String email,
    required String password,
  }) async {
    final existing = _catalog.byBaseUrl(address.baseUrl);
    final instance =
        existing ??
        SavedInstance(id: newInstanceId(), baseUrl: address.baseUrl);
    final client = OrcaApiClient(
      baseUrl: instance.baseUrl,
      httpClient: httpClient,
    );
    final result = await client.login(email: email, password: password);

    final updated = instance.withSessionCookie(result.sessionCookie);
    _catalog = existing == null
        ? _catalog.withInstance(updated, activate: true)
        : _catalog.replaceInstance(updated).activate(updated.id);
    await repository.save(_catalog);

    _leaveDemo();
    _api = client;
    _user = result.user;
    _error = null;
    _setStatus(AppStatus.signedIn);
  }

  /// Makes a saved instance active and checks its session.
  Future<void> switchTo(String instanceId) async {
    _catalog = _catalog.activate(instanceId);
    await repository.save(_catalog);
    await _activateCurrent();
  }

  /// Starts the sign-in form for a new instance; the saved ones are kept.
  Future<void> beginNewInstance() async {
    _catalog = _catalog.activate(null);
    await repository.save(_catalog);
    await _activateCurrent();
  }

  /// Signs out: the server ends the session, the cookie is deleted locally. The instance stays saved.
  Future<void> signOut() async {
    final demo = _demo;
    if (demo != null) {
      // Demo mode: nothing was stored, the simulated data is discarded.
      _demo = null;
      demo.close();
      _api = null;
      _user = null;
      _setStatus(AppStatus.signedOut);
      return;
    }
    final current = _catalog.active;
    try {
      await _api?.logout();
    } on OrcaException {
      // Sign out locally even on errors: the session is discarded for this device.
    }
    if (current != null) {
      _catalog = _catalog.replaceInstance(current.withSessionCookie(null));
      await repository.save(_catalog);
    }
    _api = null;
    _user = null;
    _setStatus(AppStatus.signedOut);
  }

  Future<void> _activateCurrent() async {
    _leaveDemo();
    final active = _catalog.active;
    _error = null;
    if (active == null || active.sessionCookie == null) {
      _api = null;
      _user = null;
      _setStatus(AppStatus.signedOut);
      return;
    }
    final client = OrcaApiClient(
      baseUrl: active.baseUrl,
      httpClient: httpClient,
      sessionCookie: active.sessionCookie,
    );
    _api = client;
    try {
      _user = await client.me();
      _setStatus(AppStatus.signedIn);
    } on ApiUnauthorizedException {
      _catalog = _catalog.replaceInstance(active.withSessionCookie(null));
      await repository.save(_catalog);
      _api = null;
      _user = null;
      _setStatus(AppStatus.signedOut);
    } on OrcaException catch (error) {
      _api = client;
      _user = null;
      _error = error;
      _setStatus(AppStatus.unreachable);
    }
  }

  void _leaveDemo() {
    _demo?.close();
    _demo = null;
  }

  void _setStatus(AppStatus status) {
    _status = status;
    notifyListeners();
  }
}

String _defaultInstanceId() =>
    DateTime.now().microsecondsSinceEpoch.toRadixString(36);
