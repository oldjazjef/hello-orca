import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';

const String ws = '11111111-1111-4111-8111-111111111111';
const String project = '22222222-2222-4222-8222-222222222222';
const String team = '33333333-3333-4333-8333-333333333333';
const String agent = '44444444-4444-4444-8444-444444444444';

Map<String, Object?> projectJson() => {
  'id': project,
  'workspaceId': ws,
  'name': 'Comics',
  'description': '',
  'createdAt': '2026-12-19T10:00:00.000Z',
  'archivedAt': null,
  'remoteWorkAllowed': true,
};

Map<String, Object?> teamJson() => {
  'id': team,
  'projectId': project,
  'templateId': null,
  'name': 'Team App',
  'handle': 'app',
  'task': '',
  'goal': '',
  'description': '',
  'workingMode': '',
  'agents': [
    {
      'id': agent,
      'name': 'Frontend',
      'handle': 'frontend',
      'rolePrompt': '',
      'capability': 'claude',
      'repositoryAliases': <String>[],
      'permissions': {'mode': 'edit', 'allowedCommands': <String>[]},
      'model': 'sonnet',
      'providerId': null,
    },
  ],
  'createdAt': '2026-12-19T10:00:00.000Z',
};

void main() {
  test('createProject posts name and description', () async {
    late http.Request seen;
    final client = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      httpClient: MockClient((request) async {
        seen = request;
        return http.Response(jsonEncode(projectJson()), 201);
      }),
    );
    final created = await client.createProject(
      ws,
      name: ' Comics ',
      description: '',
    );
    expect(seen.method, 'POST');
    expect(seen.url.path, '/api/workspaces/$ws/projects');
    expect(jsonDecode(seen.body), {'name': 'Comics', 'description': ''});
    expect(created.name, 'Comics');
  });

  test('teams are read with their agents and saved with PUT', () async {
    final requests = <http.Request>[];
    final client = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      httpClient: MockClient((request) async {
        requests.add(request);
        return request.method == 'GET'
            ? http.Response(
                jsonEncode({
                  'teams': [teamJson()],
                }),
                200,
              )
            : http.Response(jsonEncode(teamJson()), 200);
      }),
    );
    final teams = await client.listProjectTeams(ws, project);
    expect(teams.single.agents.single.model, 'sonnet');
    await client.updateProjectTeam(ws, project, team, {'name': 'x'});
    expect(requests.last.method, 'PUT');
    expect(
      requests.last.url.path,
      '/api/workspaces/$ws/projects/$project/teams/$team',
    );
    expect(
      requests.last.headers['content-type'],
      startsWith('application/json'),
    );
  });

  test('repositories come from the project detail', () async {
    final client = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      httpClient: MockClient(
        (request) async => http.Response(
          jsonEncode({
            ...projectJson(),
            'repositories': [
              {
                'id': team,
                'projectId': project,
                'url': 'git@github.com:a/b.git',
                'defaultBranch': 'main',
                'alias': 'b',
                'createdAt': '2026-12-19T10:00:00.000Z',
              },
            ],
            'plugins': <String>[],
          }),
          200,
        ),
      ),
    );
    final repositories = await client.listRepositories(ws, project);
    expect(repositories.single.alias, 'b');
  });

  test('updateProject sends the trimmed name and description', () async {
    late http.Request seen;
    final client = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      httpClient: MockClient((request) async {
        seen = request;
        return http.Response(jsonEncode(projectJson()), 200);
      }),
    );
    await client.updateProject(
      ws,
      project,
      name: ' Lumiona ',
      description: 'Game',
    );
    expect(seen.method, 'PATCH');
    expect(jsonDecode(seen.body), {'name': 'Lumiona', 'description': 'Game'});
  });

  test('deleteProject sends the name as confirmation', () async {
    late http.Request seen;
    final client = OrcaApiClient(
      baseUrl: Uri.parse('https://orca.example.com'),
      httpClient: MockClient((request) async {
        seen = request;
        return http.Response(jsonEncode({'ok': true}), 200);
      }),
    );
    await client.deleteProject(ws, project, confirmName: 'Comics ');
    expect(seen.method, 'DELETE');
    expect(jsonDecode(seen.body), {'confirmName': 'Comics'});
  });
}
