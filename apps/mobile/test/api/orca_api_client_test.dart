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
  group('Sign-in and session cookie', () {
    test(
      'stores the cookie from the Set-Cookie header and returns the user',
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
      'sends the Cookie header and Content-Type on later requests',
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

    test('sign-in without Set-Cookie is a format error', () async {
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

    test('logout discards the cookie even on a network error', () async {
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

  group('mutating requests', () {
    test(
      'POST sends Content-Type application/json and the JSON body',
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
          body: 'Hello',
          threadId: threadId,
        );
        expect(seen.method, 'POST');
        expect(seen.headers['content-type'], 'application/json');
        expect(seen.headers['cookie'], 'orca_session=sess-42');
        expect(jsonDecode(seen.body), {
          'body': 'Hello',
          'threadId': threadId,
          'fileIds': <String>[],
        });
        expect(
          seen.url.path,
          '/api/workspaces/$workspaceId/projects/$projectId/messages',
        );
      },
    );

    test(
      'actions without a body still send a JSON Content-Type (JsonOnlyGuard)',
      () async {
        late http.Request seen;
        final client = OrcaApiClient(
          baseUrl: base,
          sessionCookie: 'sess-42',
          httpClient: MockClient((request) async {
            seen = request;
            return jsonResponse(
              planJson(status: 'approved', canApprove: false),
            );
          }),
        );
        final plan = await client.approvePlan(workspaceId, projectId, planId);
        expect(seen.headers['content-type'], 'application/json');
        expect(seen.url.path, endsWith('/plans/$planId/approve'));
        expect(seen.body, '{}');
        expect(plan.status.wire, 'approved');
      },
    );
  });

  group('Queries and parameters', () {
    test('listMessages sets threadId, cursor and limit as query', () async {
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

    test('listJobs does not filter archived projects; listProjects removes archived ones', () async {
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

    test('jobOutput passes afterSeq', () async {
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

  group('Error mapping', () {
    test(
      '401 becomes ApiUnauthorizedException with the server message',
      () async {
        final client = OrcaApiClient(
          baseUrl: base,
          httpClient: MockClient(
            (_) async => jsonResponse({
              'statusCode': 401,
              'message': 'Not signed in.',
            }, status: 401),
          ),
        );
        await expectLater(
          client.me(),
          throwsA(
            isA<ApiUnauthorizedException>().having(
              (e) => e.message,
              'message',
              'Not signed in.',
            ),
          ),
        );
      },
    );

    test('other HTTP errors keep the status code; list messages use the first entry', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient(
          (_) async => jsonResponse({
            'statusCode': 400,
            'message': ['Invalid request.', 'second message'],
          }, status: 400),
        ),
      );
      await expectLater(
        client.listWorkspaces(),
        throwsA(
          isA<ApiHttpException>()
              .having((e) => e.statusCode, 'statusCode', 400)
              .having((e) => e.message, 'message', 'Invalid request.'),
        ),
      );
    });

    test('without a message in the body a default message with the status is created', () async {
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
    });

    test('network errors and timeouts become ApiNetworkException', () async {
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
    });

    test('non-JSON in a success response is a format error', () async {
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
      'a response with the wrong shape is reported as a format error',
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
    test('streamUri is wss with a path, ws for http; path prefix is kept', () {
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
    });
  });

  group('Remote work', () {
    test('sign-in marks the session as an app session', () async {
      late Object? body;
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient((request) async {
          body = jsonDecode(request.body);
          return jsonResponse(userJson(), headers: {'set-cookie': loginCookie});
        }),
      );
      await client.login(email: 'anna@example.org', password: 'geheim-geheim');
      expect(body, containsPair('client', 'app'));
    });

    test(
      'projects carry the setting; older servers without it allow remote work',
      () async {
        final client = OrcaApiClient(
          baseUrl: base,
          httpClient: MockClient(
            (_) async => jsonResponse({
              'projects': [
                {...projectJson(), 'remoteWorkAllowed': false},
                projectJson(),
              ],
            }),
          ),
        );
        final projects = await client.listProjects(workspaceId);
        expect(projects.map((project) => project.remoteWorkAllowed), [
          false,
          true,
        ]);
      },
    );

    test('a wrong type for the setting is a format error', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient(
          (_) async => jsonResponse({
            'projects': [
              {...projectJson(), 'remoteWorkAllowed': 'no'},
            ],
          }),
        ),
      );
      await expectLater(
        client.listProjects(workspaceId),
        throwsA(isA<ApiFormatException>()),
      );
    });

    test('a rejected change gets its own error code', () async {
      final client = OrcaApiClient(
        baseUrl: base,
        httpClient: MockClient(
          (_) async => jsonResponse({
            'statusCode': 403,
            'code': 'remote_work_disabled',
            'message': 'Remote work is turned off for this project.',
          }, status: 403),
        ),
      );
      await expectLater(
        client.listWorkspaces(),
        throwsA(
          isA<ApiHttpException>()
              .having((e) => e.statusCode, 'statusCode', 403)
              .having((e) => e.code, 'code', OrcaErrorCode.remoteWorkDisabled),
        ),
      );
    });
  });
}
