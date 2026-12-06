import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/session/instance_address.dart';
import 'package:orca_mobile/src/session/instance_catalog.dart';

import '../support/fixtures.dart';
import '../support/memory_key_value_store.dart';

http.Response json(
  Object body, {
  int status = 200,
  Map<String, String>? headers,
}) => http.Response(
  jsonEncode(body),
  status,
  headers: {'content-type': 'application/json', ...?headers},
);

/// Server-Fake: Anmeldung setzt ein Cookie je Instanz, `/auth/me` prüft das Cookie.
http.Client fakeServer({
  Set<String> validCookies = const {},
  bool offline = false,
}) {
  return MockClient((request) async {
    if (offline) {
      throw http.ClientException('offline');
    }
    final path = request.url.path;
    if (path.endsWith('/api/auth/login')) {
      final body = jsonDecode(request.body) as Map<String, Object?>;
      if (body['password'] != 'geheim-geheim') {
        return json({
          'statusCode': 401,
          'message': 'E-Mail oder Passwort falsch.',
        }, status: 401);
      }
      return json(
        userJson(),
        headers: {
          'set-cookie':
              'orca_session=cookie-${request.url.host}; Path=/; HttpOnly',
        },
      );
    }
    if (path.endsWith('/api/auth/me')) {
      final cookie = request.headers['cookie'];
      if (cookie != null &&
          validCookies.contains(cookie.replaceFirst('orca_session=', ''))) {
        return json(userJson());
      }
      return json({
        'statusCode': 401,
        'message': 'Nicht angemeldet.',
      }, status: 401);
    }
    if (path.endsWith('/api/auth/logout')) {
      return json({'ok': true});
    }
    return json({'message': 'nicht gefunden'}, status: 404);
  });
}

void main() {
  late MemoryKeyValueStore store;
  late InstanceRepository repository;

  setUp(() {
    store = MemoryKeyValueStore();
    repository = InstanceRepository(store);
  });

  AppState appState(http.Client client, {String newId = 'inst-new'}) =>
      AppState(
        repository: repository,
        httpClient: client,
        newInstanceId: () => newId,
      );

  test('ohne gespeicherte Instanz startet die App abgemeldet', () async {
    final state = appState(fakeServer());
    await state.start();
    expect(state.status, AppStatus.signedOut);
    expect(state.api, isNull);
  });

  test('Anmeldung speichert Instanz samt Cookie und macht sie aktiv', () async {
    final state = appState(fakeServer());
    await state.start();
    await state.signIn(
      address: InstanceAddress.parse('orca.example.com'),
      email: 'anna@example.org',
      password: 'geheim-geheim',
    );
    expect(state.status, AppStatus.signedIn);
    expect(state.user?.displayName, 'Anna');
    expect(state.activeInstance?.sessionCookie, 'cookie-orca.example.com');

    final reloaded = await repository.load();
    expect(reloaded.active?.baseUrl.host, 'orca.example.com');
    expect(reloaded.active?.sessionCookie, 'cookie-orca.example.com');
  });

  test('falsches Passwort wirft eine Fehlermeldung des Servers und speichert nichts', () async {
    final state = appState(fakeServer());
    await state.start();
    await expectLater(
      state.signIn(
        address: InstanceAddress.parse('orca.example.com'),
        email: 'anna@example.org',
        password: 'falsch',
      ),
      throwsA(isA<Object>()),
    );
    expect(state.status, AppStatus.signedOut);
    expect((await repository.load()).instances, isEmpty);
  });

  test(
    'mehrere Instanzen: zwischen ihnen wechseln, jede mit eigenem Cookie',
    () async {
      final state = appState(
        fakeServer(
          validCookies: {'cookie-a.example.com', 'cookie-b.example.com'},
        ),
      );
      await state.start();
      await state.signIn(
        address: InstanceAddress.parse('a.example.com'),
        email: 'anna@example.org',
        password: 'geheim-geheim',
      );
      await state.beginNewInstance();
      expect(state.status, AppStatus.signedOut);
      await state.signIn(
        address: InstanceAddress.parse('b.example.com'),
        email: 'anna@example.org',
        password: 'geheim-geheim',
      );
      expect(state.instances.map((i) => i.label), [
        'a.example.com',
        'b.example.com',
      ]);

      final first = state.instances.first;
      await state.switchTo(first.id);
      expect(state.status, AppStatus.signedIn);
      expect(state.activeInstance?.baseUrl.host, 'a.example.com');
      expect(state.api?.sessionCookie, 'cookie-a.example.com');
    },
  );

  test(
    'abgelaufene Session: Cookie wird verworfen und das Formular erscheint',
    () async {
      store.values[InstanceRepository.storageKey] = jsonEncode(
        InstanceCatalog(
          instances: [
            SavedInstance(
              id: 'inst-1',
              baseUrl: Uri.parse('https://orca.example.com'),
              sessionCookie: 'alt',
            ),
          ],
          activeId: 'inst-1',
        ).toJson(),
      );
      final state = appState(fakeServer());
      await state.start();
      expect(state.status, AppStatus.signedOut);
      expect((await repository.load()).active?.sessionCookie, isNull);
    },
  );

  test(
    'gespeicherte gültige Session wird beim Start wiederhergestellt',
    () async {
      store.values[InstanceRepository.storageKey] = jsonEncode(
        InstanceCatalog(
          instances: [
            SavedInstance(
              id: 'inst-1',
              baseUrl: Uri.parse('https://orca.example.com'),
              sessionCookie: 'gut',
            ),
          ],
          activeId: 'inst-1',
        ).toJson(),
      );
      final state = appState(fakeServer(validCookies: {'gut'}));
      await state.start();
      expect(state.status, AppStatus.signedIn);
      expect(state.api?.sessionCookie, 'gut');
    },
  );

  test('nicht erreichbare Instanz zeigt einen Hinweis, die Session bleibt erhalten', () async {
    store.values[InstanceRepository.storageKey] = jsonEncode(
      InstanceCatalog(
        instances: [
          SavedInstance(
            id: 'inst-1',
            baseUrl: Uri.parse('https://orca.example.com'),
            sessionCookie: 'gut',
          ),
        ],
        activeId: 'inst-1',
      ).toJson(),
    );
    final state = appState(fakeServer(offline: true));
    await state.start();
    expect(state.status, AppStatus.unreachable);
    expect(state.error, contains('nicht erreichbar'));
    expect((await repository.load()).active?.sessionCookie, 'gut');
  });

  test(
    'Abmelden verwirft das Cookie lokal, die Instanz bleibt gespeichert',
    () async {
      final state = appState(fakeServer());
      await state.start();
      await state.signIn(
        address: InstanceAddress.parse('orca.example.com'),
        email: 'anna@example.org',
        password: 'geheim-geheim',
      );
      await state.signOut();
      expect(state.status, AppStatus.signedOut);
      final reloaded = await repository.load();
      expect(reloaded.instances, hasLength(1));
      expect(reloaded.active?.sessionCookie, isNull);
    },
  );

  test('ein unlesbarer Speicher wird wie leer behandelt', () async {
    store.values[InstanceRepository.storageKey] = '{kaputt';
    expect((await repository.load()).instances, isEmpty);
  });
}
