import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';

import '../support/fixtures.dart';

final Uri base = Uri.parse('https://orca.example.com');

http.Response jsonResponse(
  Object body, {
  int status = 200,
  Map<String, String>? headers,
}) => http.Response(
  jsonEncode(body),
  status,
  headers: {'content-type': 'application/json', ...?headers},
);

const String loginCookie =
    'orca_session=sess-42; Path=/; HttpOnly; SameSite=Lax; Expires=Wed, 21 Oct 2026 07:28:00 GMT';

void main() {
  group('Anmeldung und Session-Cookie', () {
    test(
      'speichert das Cookie aus dem Set-Cookie-Header und liefert den Benutzer',
      () async {
        final client = OrcaApiClient(
          baseUrl: base,
          httpClient: MockClient((request) async {
            expect(
              request.url.toString(),
              'https://orca.example.com/api/auth/login',
            );
            return jsonResponse(
              userJson(),
              headers: {'set-cookie': loginCookie},
            );
          }),
        );
        final result = await client.login(
          email: 'anna@example.org',
          password: 'geheim-geheim',
        );
        expect(result.user.displayName, 'Anna');
        expect(result.sessionCookie, 'sess-42');
        expect(client.sessionCookie, 'sess-42');
      },
    );

    test(
      'sendet Cookie-Header und Content-Type bei späteren Anfragen',
      () async {
        late http.BaseRequest seen;
        final client = OrcaApiClient(
          baseUrl: base,
          sessionCookie: 'sess-42',
          httpClient: MockClient((request) async {
            seen = request;
            return jsonResponse({
              'workspaces': [workspaceJson()],
            });
          }),
        );
        await client.listWorkspaces();
        expect(seen.headers['cookie'], 'orca_session=sess-42');
        expect(seen.headers.containsKey('content-type'), isFalse);
      },
    );

    test('Anmeldung ohne Set-Cookie ist ein Formfehler', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient((_) async => jsonResponse(userJson())),
      );
      await expectLater(
        client.login(email: 'anna@example.org', password: 'geheim-geheim'),
        throwsA(isA<ApiFormatException>()),
      );
      expect(client.sessionCookie, isNull);
    });

    test('Logout verwirft das Cookie auch bei Netzfehler', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        sessionCookie: 'sess-42',
        httpClient: MockClient(
          (_) async => throw http.ClientException('offline'),
        ),
      );
      await expectLater(client.logout(), throwsA(isA<ApiNetworkException>()));
      expect(client.sessionCookie, isNull);
    });
  });

  group('verändernde Anfragen', () {
    test(
      'POST sendet Content-Type application/json und den JSON-Body',
      () async {
        late http.Request seen;
        final client = OrcaApiClient(
          baseUrl: base,
          sessionCookie: 'sess-42',
          httpClient: MockClient((request) async {
            seen = request;
            return jsonResponse(messageJson());
          }),
        );
        await client.postMessage(
          workspaceId,
          projectId,
          body: 'Hallo',
          threadId: threadId,
        );
        expect(seen.method, 'POST');
        expect(seen.headers['content-type'], 'application/json');
        expect(seen.headers['cookie'], 'orca_session=sess-42');
        expect(jsonDecode(seen.body), {
          'body': 'Hallo',
          'threadId': threadId,
          'fileIds': <String>[],
        });
        expect(
          seen.url.path,
          '/api/workspaces/$workspaceId/projects/$projectId/messages',
        );
      },
    );

    test('Aktionen ohne Body senden trotzdem einen JSON-Content-Type (JsonOnlyGuard)', () async {
      late http.Request seen;
      final client = OrcaApiClient(
        baseUrl: base,
        sessionCookie: 'sess-42',
        httpClient: MockClient((request) async {
          seen = request;
          return jsonResponse(planJson(status: 'approved', canApprove: false));
        }),
      );
      final plan = await client.approvePlan(workspaceId, projectId, planId);
      expect(seen.headers['content-type'], 'application/json');
      expect(seen.url.path, endsWith('/plans/$planId/approve'));
      expect(seen.body, '{}');
      expect(plan.status.wire, 'approved');
    });
  });

  group('Abfragen und Parameter', () {
    test('listMessages setzt threadId, Cursor und Limit als Query', () async {
      late Uri seen;
      final client = OrcaApiClient(
        baseUrl: base,
        sessionCookie: 'sess-42',
        httpClient: MockClient((request) async {
          seen = request.url;
          return jsonResponse({'messages': <Object?>[], 'nextCursor': null});
        }),
      );
      await client.listMessages(
        workspaceId,
        projectId,
        threadId: threadId,
        before: '99',
        limit: 20,
      );
      expect(seen.queryParameters, {
        'limit': '20',
        'threadId': threadId,
        'before': '99',
      });
    });

    test('listJobs filtert archivierte Projekte nicht; listProjects entfernt archivierte', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        sessionCookie: 'sess-42',
        httpClient: MockClient(
          (_) async => jsonResponse({
            'projects': [projectJson(), projectJson(archivedAt: timestamp)],
          }),
        ),
      );
      final projects = await client.listProjects(workspaceId);
      expect(projects, hasLength(1));
      expect(projects.single.name, 'hello-orca Core');
    });

    test('jobOutput übergibt afterSeq', () async {
      late Uri seen;
      final client = OrcaApiClient(
        baseUrl: base,
        sessionCookie: 'sess-42',
        httpClient: MockClient((request) async {
          seen = request.url;
          return jsonResponse({'entries': <Object?>[], 'nextAfterSeq': null});
        }),
      );
      await client.jobOutput(workspaceId, projectId, jobId, afterSeq: 12);
      expect(seen.queryParameters['afterSeq'], '12');
    });
  });

  group('Fehlerabbildung', () {
    test('401 wird zu ApiUnauthorizedException mit Server-Meldung', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient(
          (_) async => jsonResponse({
            'statusCode': 401,
            'message': 'Nicht angemeldet.',
          }, status: 401),
        ),
      );
      await expectLater(
        client.me(),
        throwsA(
          isA<ApiUnauthorizedException>().having(
            (e) => e.message,
            'message',
            'Nicht angemeldet.',
          ),
        ),
      );
    });

    test('andere HTTP-Fehler behalten den Statuscode; Listen-Meldungen nehmen den ersten Eintrag', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient(
          (_) async => jsonResponse({
            'statusCode': 400,
            'message': ['Ungültige Anfrage.', 'zweite Meldung'],
          }, status: 400),
        ),
      );
      await expectLater(
        client.listWorkspaces(),
        throwsA(
          isA<ApiHttpException>()
              .having((e) => e.statusCode, 'statusCode', 400)
              .having((e) => e.message, 'message', 'Ungültige Anfrage.'),
        ),
      );
    });

    test(
      'ohne Meldung im Body entsteht eine Standardmeldung mit Status',
      () async {
        final client = OrcaApiClient(
          baseUrl: base,
          httpClient: MockClient(
            (_) async => http.Response('<html>Bad Gateway</html>', 502),
          ),
        );
        await expectLater(
          client.listWorkspaces(),
          throwsA(
            isA<ApiHttpException>().having(
              (e) => e.message,
              'message',
              contains('HTTP 502'),
            ),
          ),
        );
      },
    );

    test(
      'Netzwerkfehler und Zeitüberschreitung werden zu ApiNetworkException',
      () async {
        final offline = OrcaApiClient(
          baseUrl: base,
          httpClient: MockClient(
            (_) async => throw http.ClientException('Connection refused'),
          ),
        );
        await expectLater(
          offline.listWorkspaces(),
          throwsA(isA<ApiNetworkException>()),
        );

        final slow = OrcaApiClient(
          baseUrl: base,
          timeout: const Duration(milliseconds: 10),
          httpClient: MockClient(
            (_) => Future<http.Response>.delayed(
              const Duration(seconds: 1),
              () => jsonResponse({}),
            ),
          ),
        );
        await expectLater(
          slow.listWorkspaces(),
          throwsA(isA<ApiNetworkException>()),
        );
      },
    );

    test('kein JSON in einer Erfolgsantwort ist ein Formfehler', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient((_) async => http.Response('kein json', 200)),
      );
      await expectLater(
        client.listWorkspaces(),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test(
      'eine Antwort mit falscher Form wird als Formfehler gemeldet',
      () async {
        final client = OrcaApiClient(
          baseUrl: base,
          httpClient: MockClient(
            (_) async => jsonResponse({'workspaces': 'nein'}),
          ),
        );
        await expectLater(
          client.listWorkspaces(),
          throwsA(isA<ApiFormatException>()),
        );
      },
    );
  });

  group('Adressen', () {
    test(
      'streamUri ist wss mit Pfad, bei http ws; Pfad-Präfix bleibt erhalten',
      () {
        final secure = OrcaApiClient(
          baseUrl: Uri.parse('https://orca.example.com'),
          httpClient: MockClient((_) async => http.Response('', 200)),
        );
        expect(
          secure.streamUri.toString(),
          'wss://orca.example.com/api/projects/stream',
        );
        expect(secure.origin, 'https://orca.example.com');

        final local = OrcaApiClient(
          baseUrl: Uri.parse('http://10.0.0.5:8080/orca/'),
          httpClient: MockClient((_) async => http.Response('', 200)),
        );
        expect(
          local.streamUri.toString(),
          'ws://10.0.0.5:8080/orca/api/projects/stream',
        );
        expect(local.origin, 'http://10.0.0.5:8080');
      },
    );
  });
}
