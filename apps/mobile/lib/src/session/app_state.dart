import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/session/instance_address.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';

/// Zustand der Anmeldung.
enum AppStatus {
  /// Gespeicherte Instanzen werden gelesen und die Session geprüft.
  loading,

  /// Keine gültige Session für die aktive Instanz: Anmeldeformular.
  signedOut,

  /// Angemeldet, [AppState.api] ist nutzbar.
  signedIn,

  /// Die aktive Instanz ist nicht erreichbar; die Session bleibt gespeichert.
  unreachable,
}

/// Anwendungszustand: gespeicherte Instanzen, aktive Instanz, Anmeldung (FR-MOB-02).
class AppState extends ChangeNotifier {
  AppState({
    required this.repository,
    required this.httpClient,
    this.newInstanceId = _defaultInstanceId,
  });

  final InstanceRepository repository;
  final http.Client httpClient;

  /// Erzeugt die ID einer neuen Instanz (in Tests fest vorgegeben).
  final String Function() newInstanceId;

  AppStatus _status = AppStatus.loading;
  InstanceCatalog _catalog = InstanceCatalog.empty;
  OrcaApiClient? _api;
  UserProfile? _user;
  String? _error;

  AppStatus get status => _status;
  List<SavedInstance> get instances => _catalog.instances;
  SavedInstance? get activeInstance => _catalog.active;
  OrcaApiClient? get api => _api;
  UserProfile? get user => _user;

  /// Meldung für den Zustand [AppStatus.unreachable]; sonst `null`.
  String? get error => _error;

  /// Liest die gespeicherten Instanzen und prüft die Session der aktiven.
  Future<void> start() async {
    _catalog = await repository.load();
    await _activateCurrent();
  }

  /// Wiederholt die Prüfung der aktiven Instanz (z. B. nach einem Netzfehler).
  Future<void> retry() => _activateCurrent();

  /// Meldet an, speichert die Instanz samt Cookie und macht sie aktiv. Wirft [OrcaException] bei Fehlern.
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

    _api = client;
    _user = result.user;
    _error = null;
    _setStatus(AppStatus.signedIn);
  }

  /// Macht eine gespeicherte Instanz aktiv und prüft ihre Session.
  Future<void> switchTo(String instanceId) async {
    _catalog = _catalog.activate(instanceId);
    await repository.save(_catalog);
    await _activateCurrent();
  }

  /// Startet das Anmeldeformular für eine neue Instanz; die gespeicherten bleiben erhalten.
  Future<void> beginNewInstance() async {
    _catalog = _catalog.activate(null);
    await repository.save(_catalog);
    await _activateCurrent();
  }

  /// Meldet ab: der Server beendet die Session, das Cookie wird lokal gelöscht. Die Instanz bleibt gespeichert.
  Future<void> signOut() async {
    final current = _catalog.active;
    try {
      await _api?.logout();
    } on OrcaException {
      // Auch bei Fehlern lokal abmelden: die Session ist für dieses Gerät verworfen.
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
      _error = error.message;
      _setStatus(AppStatus.unreachable);
    }
  }

  void _setStatus(AppStatus status) {
    _status = status;
    notifyListeners();
  }
}

String _defaultInstanceId() =>
    DateTime.now().microsecondsSinceEpoch.toRadixString(36);
