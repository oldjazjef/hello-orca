import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/core/errors.dart';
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

/// Fake server: signing in sets a cookie per instance, `/auth/me` checks the cookie.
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
          'message': 'Wrong email or password.',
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
    return json({'message': 'not found'}, status: 404);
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

  test('without a saved instance the app starts signed out', () async {
    final state = appState(fakeServer());
    await state.start();
    expect(state.status, AppStatus.signedOut);
    expect(state.api, isNull);
  });

  test(
    'signing in stores the instance with its cookie and makes it active',
    () async {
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
    },
  );

  test('a wrong password throws the server error and stores nothing', () async {
    final state = appState(fakeServer());
    await state.start();
    await expectLater(
      state.signIn(
        address: InstanceAddress.parse('orca.example.com'),
        email: 'anna@example.org',
        password: 'wrong',
      ),
      throwsA(isA<Object>()),
    );
    expect(state.status, AppStatus.signedOut);
    expect((await repository.load()).instances, isEmpty);
  });

  test(
    'several instances: switch between them, each with its own cookie',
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
    'expired session: the cookie is discarded and the form appears',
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

  test('a stored valid session is restored on start', () async {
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
  });

  test(
    'an unreachable instance shows a notice and the session is kept',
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
      final state = appState(fakeServer(offline: true));
      await state.start();
      expect(state.status, AppStatus.unreachable);
      expect(state.error?.code, OrcaErrorCode.unreachable);
      expect((await repository.load()).active?.sessionCookie, 'gut');
    },
  );

  test(
    'signing out discards the cookie locally, the instance stays saved',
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

  test('an unreadable store is treated as empty', () async {
    store.values[InstanceRepository.storageKey] = '{kaputt';
    expect((await repository.load()).instances, isEmpty);
  });
}
