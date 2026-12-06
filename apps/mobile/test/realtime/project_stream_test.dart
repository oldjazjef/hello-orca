import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/realtime.dart';
import 'package:orca_mobile/src/realtime/live_connection.dart';
import 'package:orca_mobile/src/realtime/project_stream.dart';

import '../support/fixtures.dart';

const String otherProjectId = '0a1b2c3d-4e5f-4061-8273-849a5b6c7d8e';

/// Fake-Verbindung: der Test schickt Nachrichten vom Server und prüft, was der Client gesendet hat.
class FakeConnection implements LiveConnection {
  final StreamController<Object?> incoming =
      StreamController<Object?>.broadcast();
  final List<String> sent = <String>[];

  @override
  Stream<Object?> get messages => incoming.stream;

  @override
  void add(String text) => sent.add(text);

  @override
  Future<void> close() async {
    if (!incoming.isClosed) {
      await incoming.close();
    }
  }

  /// Der Server beendet die Verbindung.
  Future<void> serverCloses() => close();
}

/// Verbindungsaufbau mit vorgegebenem Ergebnis je Versuch: eine Verbindung oder ein Fehler.
class ScriptedConnector {
  ScriptedConnector(this.script);

  final List<Object> script;
  final List<FakeConnection> opened = <FakeConnection>[];
  int attempts = 0;

  Future<LiveConnection> call(Uri uri, Map<String, String> headers) async {
    attempts++;
    final next = script.removeAt(0);
    if (next is FakeConnection) {
      opened.add(next);
      return next;
    }
    throw next;
  }
}

Future<void> settle() async {
  for (var i = 0; i < 20; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

String subscribeFrame(List<String> ids) =>
    jsonEncode({'type': 'subscribe', 'projectIds': ids});

String messageFrame(String body) => jsonEncode({
  'type': 'messageCreated',
  'projectId': projectId,
  'message': messageJson(body: body),
});

void main() {
  final uri = Uri.parse('wss://orca.example.com/api/projects/stream');

  test('reconnectDelay steigt von 1 s auf höchstens 30 s', () {
    expect(
      [
        for (var attempt = 1; attempt <= 7; attempt++)
          reconnectDelay(attempt).inSeconds,
      ],
      [1, 2, 4, 8, 16, 30, 30],
    );
    expect(reconnectDelay(0), const Duration(seconds: 1));
  });

  test(
    'abonniert beim Verbinden und sendet nach jedem Wiederverbinden erneut',
    () async {
      final first = FakeConnection();
      final second = FakeConnection();
      final connector = ScriptedConnector([first, second]);
      final sleeps = <Duration>[];
      final stream = ProjectStream(
        uri: uri,
        headers: const {'cookie': 'orca_session=s'},
        connect: connector.call,
        sleep: (duration) async => sleeps.add(duration),
      )..subscribe([projectId]);

      final run = stream.run();
      await settle();
      expect(first.sent, [
        subscribeFrame([projectId]),
      ]);

      await first.serverCloses();
      await settle();
      expect(sleeps, [const Duration(seconds: 1)]);
      expect(second.sent, [
        subscribeFrame([projectId]),
      ]);

      await stream.close();
      await run;
    },
  );

  test('wartet gestaffelt bei fehlgeschlagenen Verbindungsversuchen', () async {
    final connection = FakeConnection();
    final connector = ScriptedConnector([
      StateError('kein Netz'),
      StateError('kein Netz'),
      connection,
    ]);
    final sleeps = <Duration>[];
    final stream = ProjectStream(
      uri: uri,
      headers: const {},
      connect: connector.call,
      sleep: (duration) async => sleeps.add(duration),
    )..subscribe([projectId]);

    final run = stream.run();
    await settle();
    expect(connector.attempts, 3);
    expect(sleeps, [const Duration(seconds: 1), const Duration(seconds: 2)]);
    expect(connection.sent, [
      subscribeFrame([projectId]),
    ]);

    await stream.close();
    await run;
  });

  test(
    'setzt die Wartezeit nach einer erfolgreichen Verbindung zurück',
    () async {
      final first = FakeConnection();
      final second = FakeConnection();
      final connector = ScriptedConnector([
        StateError('x'),
        first,
        StateError('y'),
        second,
      ]);
      final sleeps = <Duration>[];
      final stream = ProjectStream(
        uri: uri,
        headers: const {},
        connect: connector.call,
        sleep: (duration) async => sleeps.add(duration),
      )..subscribe([projectId]);
      final run = stream.run();
      await settle();
      await first.serverCloses();
      await settle();
      // 1 s nach dem ersten Fehler, dann Verbindung. Nach deren Abbruch wieder 1 s (Reset), danach der Fehlversuch mit 2 s.
      expect(sleeps, [
        const Duration(seconds: 1),
        const Duration(seconds: 1),
        const Duration(seconds: 2),
      ]);
      expect(second.sent, [
        subscribeFrame([projectId]),
      ]);
      await stream.close();
      await run;
    },
  );

  test('gibt gültige Ereignisse weiter und verwirft kaputte Nachrichten ohne Abbruch', () async {
    final connection = FakeConnection();
    final stream = ProjectStream(
      uri: uri,
      headers: const {},
      connect: ScriptedConnector([connection]).call,
      sleep: (_) async {},
    )..subscribe([projectId]);
    final received = <ProjectServerMessage>[];
    final subscription = stream.events.listen(received.add);
    final run = stream.run();
    await settle();

    connection
      ..incoming.add('kein json {')
      ..incoming.add(jsonEncode({'type': 'unbekannt'}))
      ..incoming.add(42)
      ..incoming.add(messageFrame('Hallo'));
    await settle();

    expect(received, hasLength(1));
    expect((received.single as MessageCreatedEvent).message.body, 'Hallo');

    await subscription.cancel();
    await stream.close();
    await run;
  });

  test(
    'subscribe und unsubscribe während der Verbindung werden sofort gesendet',
    () async {
      final connection = FakeConnection();
      final stream = ProjectStream(
        uri: uri,
        headers: const {},
        connect: ScriptedConnector([connection]).call,
        sleep: (_) async {},
      );
      final run = stream.run();
      await settle();

      stream.subscribe([projectId]);
      stream.subscribe([projectId]);
      stream.subscribe([otherProjectId]);
      stream.unsubscribe([projectId]);
      await settle();

      expect(connection.sent, [
        subscribeFrame([projectId]),
        subscribeFrame([otherProjectId]),
        jsonEncode({
          'type': 'unsubscribe',
          'projectIds': [projectId],
        }),
      ]);
      expect(stream.subscribedProjectIds, {otherProjectId});

      await stream.close();
      await run;
    },
  );

  test('meldet Zustandswechsel und beendet die Schleife bei close', () async {
    final connection = FakeConnection();
    final stream = ProjectStream(
      uri: uri,
      headers: const {},
      connect: ScriptedConnector([StateError('x'), connection]).call,
      sleep: (_) async {},
    )..subscribe([projectId]);
    final states = <StreamState>[];
    final subscription = stream.states.listen(states.add);
    final run = stream.run();
    await settle();
    expect(states, [
      StreamState.connecting,
      StreamState.reconnecting,
      StreamState.connected,
    ]);

    await stream.close();
    await run;
    await settle();
    expect(states.last, StreamState.closed);
    await subscription.cancel();
  });

  test(
    'schliesst eine Verbindung, die erst nach close aufgebaut wurde',
    () async {
      final late = FakeConnection();
      final gate = Completer<void>();
      final stream = ProjectStream(
        uri: uri,
        headers: const {},
        connect: (u, h) async {
          await gate.future;
          return late;
        },
        sleep: (_) async {},
      );
      final run = stream.run();
      await stream.close();
      gate.complete();
      await run;
      expect(late.incoming.isClosed, isTrue);
    },
  );
}
