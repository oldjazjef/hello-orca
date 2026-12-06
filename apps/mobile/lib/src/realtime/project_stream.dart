import 'dart:async';
import 'dart:convert';

import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';
import 'package:orca_mobile/src/realtime/live_connection.dart';

/// Wartet die angegebene Dauer. In Tests durch einen Fake ersetzbar.
typedef Sleep = Future<void> Function(Duration duration);

/// Zustand des Live-Streams für die Oberfläche.
enum StreamState { connecting, connected, reconnecting, closed }

/// Wartezeit vor dem `attempt`-ten Wiederverbindungsversuch: 1, 2, 4, 8, 16, dann höchstens 30 Sekunden.
Duration reconnectDelay(int attempt) {
  final exponent = (attempt - 1).clamp(0, 5);
  final seconds = 1 << exponent;
  return Duration(seconds: seconds > 30 ? 30 : seconds);
}

/// Live-Verbindung zu `/api/projects/stream` (FR-MOB-05).
///
/// Verbindet sich, abonniert alle Projekte aus [subscribe] (auch nach jedem Wiederverbinden), leitet die Ereignisse
/// weiter und wiederholt den Aufbau mit gestaffelter Wartezeit ([reconnectDelay]). Nicht lesbare Nachrichten werden
/// verworfen, damit eine einzelne fehlerhafte Nachricht die Verbindung nicht beendet.
class ProjectStream {
  ProjectStream({
    required this.uri,
    required this.headers,
    required this.connect,
    this.sleep = _defaultSleep,
  });

  final Uri uri;
  final Map<String, String> headers;
  final LiveConnector connect;
  final Sleep sleep;

  final Set<String> _projectIds = <String>{};
  final StreamController<ProjectServerMessage> _events =
      StreamController<ProjectServerMessage>.broadcast();
  final StreamController<StreamState> _states =
      StreamController<StreamState>.broadcast();
  LiveConnection? _connection;
  StreamSubscription<Object?>? _subscription;
  Completer<void>? _ended;
  bool _closed = false;
  int _attempt = 0;

  /// Ereignisse des Servers (Nachrichten, Jobs, Runner, Ausgabe).
  Stream<ProjectServerMessage> get events => _events.stream;

  /// Zustandswechsel der Verbindung.
  Stream<StreamState> get states => _states.stream;

  /// Abonnierte Projekt-IDs.
  Set<String> get subscribedProjectIds => Set<String>.unmodifiable(_projectIds);

  /// Abonniert Projekte. Ist die Verbindung offen, geht das Abo sofort raus; sonst beim nächsten Verbinden.
  void subscribe(Iterable<String> projectIds) {
    final added = <String>[];
    for (final projectId in projectIds) {
      if (_projectIds.add(projectId)) {
        added.add(projectId);
      }
    }
    if (added.isNotEmpty) {
      _sendIfConnected(_encode('subscribe', added));
    }
  }

  /// Beendet das Abo der Projekte.
  void unsubscribe(Iterable<String> projectIds) {
    final removed = <String>[];
    for (final projectId in projectIds) {
      if (_projectIds.remove(projectId)) {
        removed.add(projectId);
      }
    }
    if (removed.isNotEmpty) {
      _sendIfConnected(_encode('unsubscribe', removed));
    }
  }

  /// Läuft, bis [close] aufgerufen wird. Verbindet, liest und verbindet bei Abbruch neu.
  Future<void> run() async {
    while (!_closed) {
      _emitState(
        _attempt == 0 ? StreamState.connecting : StreamState.reconnecting,
      );
      final connection = await _tryConnect();
      if (connection != null) {
        if (_closed) {
          await connection.close();
        } else {
          await _serve(connection);
        }
      }
      if (_closed) {
        break;
      }
      _attempt++;
      await sleep(reconnectDelay(_attempt));
    }
  }

  /// Beendet die Verbindung endgültig; danach kehrt [run] zurück.
  Future<void> close() async {
    if (_closed) {
      return;
    }
    _closed = true;
    _emitState(StreamState.closed);
    await _subscription?.cancel();
    _subscription = null;
    final ended = _ended;
    if (ended != null && !ended.isCompleted) {
      ended.complete();
    }
    await _connection?.close();
    _connection = null;
    await _events.close();
    await _states.close();
  }

  /// Verarbeitet eine Verbindung, bis sie endet (Abbruch oder Fehler).
  Future<void> _serve(LiveConnection connection) async {
    final ended = Completer<void>();
    _ended = ended;
    _connection = connection;
    _attempt = 0;
    _subscription = connection.messages.listen(
      _onRaw,
      onError: (Object _) {
        if (!ended.isCompleted) {
          ended.complete();
        }
      },
      onDone: () {
        if (!ended.isCompleted) {
          ended.complete();
        }
      },
      cancelOnError: true,
    );
    // Nach jedem Verbindungsaufbau alle Projekte erneut abonnieren, sonst liefert der Server nichts.
    if (_projectIds.isNotEmpty) {
      connection.add(_encode('subscribe', _projectIds.toList()));
    }
    _emitState(StreamState.connected);
    await ended.future;
    await _subscription?.cancel();
    _subscription = null;
    _ended = null;
    _connection = null;
  }

  Future<LiveConnection?> _tryConnect() async {
    try {
      return await connect(uri, headers);
    } on Object {
      return null;
    }
  }

  void _onRaw(Object? raw) {
    if (raw is! String) {
      return;
    }
    final ProjectServerMessage message;
    try {
      message = ProjectServerMessage.fromJson(decodeJsonText(raw));
    } on OrcaException {
      return;
    }
    if (!_events.isClosed) {
      _events.add(message);
    }
  }

  void _sendIfConnected(String text) {
    _connection?.add(text);
  }

  void _emitState(StreamState state) {
    if (!_states.isClosed) {
      _states.add(state);
    }
  }

  static String _encode(String type, List<String> projectIds) =>
      jsonEncode({'type': type, 'projectIds': projectIds});
}

Future<void> _defaultSleep(Duration duration) => Future<void>.delayed(duration);
