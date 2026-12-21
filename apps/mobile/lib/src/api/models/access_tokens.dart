import 'dart:convert';

import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Longest name of an access token (`ACCESS_TOKEN_NAME_MAX`).
const int accessTokenNameMax = 60;

/// `read`: search and read; `propose`: also add entries that wait for a review.
enum AccessTokenScope {
  read('read'),
  propose('propose');

  const AccessTokenScope(this.wire);

  final String wire;
}

DateTime? _time(Object? value) => switch (value) {
  final String text when isIsoTimestamp(text) => parseIsoTimestamp(text),
  _ => null,
};

/// A project a token can be limited to.
class AccessTokenProject {
  const AccessTokenProject({
    required this.id,
    required this.name,
    required this.workspaceName,
  });

  factory AccessTokenProject.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'name': String name,
      'workspaceName': String workspaceName,
    } =>
      AccessTokenProject(id: id, name: name, workspaceName: workspaceName),
    _ => throw ApiFormatException.shape('AccessTokenProject'),
  };

  final String id;
  final String name;
  final String workspaceName;

  String get label => '$workspaceName / $name';
}

/// A personal access token for the external MCP endpoint (`AccessToken`). The token itself is never part of it.
class AccessToken {
  const AccessToken({
    required this.id,
    required this.name,
    required this.hint,
    required this.scope,
    required this.allProjects,
    required this.projects,
    required this.createdAt,
    this.expiresAt,
    this.revokedAt,
    this.lastUsedAt,
  });

  factory AccessToken.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'name': String name,
      'hint': String hint,
      'scope': String scope,
      'allProjects': bool allProjects,
      'projects': List<Object?> projects,
      'createdAt': String createdAt,
    }
        when isIsoTimestamp(createdAt) =>
      AccessToken(
        id: id,
        name: name,
        hint: hint,
        scope: enumFromWire(
          AccessTokenScope.values,
          scope,
          'AccessToken',
          (value) => value.wire,
        ),
        allProjects: allProjects,
        projects: [
          for (final project in projects) AccessTokenProject.fromJson(project),
        ],
        createdAt: parseIsoTimestamp(createdAt),
        expiresAt: _time(json['expiresAt']),
        revokedAt: _time(json['revokedAt']),
        lastUsedAt: _time(json['lastUsedAt']),
      ),
    _ => throw ApiFormatException.shape('AccessToken'),
  };

  final String id;
  final String name;

  /// Last 4 characters, to tell tokens apart.
  final String hint;
  final AccessTokenScope scope;
  final bool allProjects;
  final List<AccessTokenProject> projects;
  final DateTime createdAt;
  final DateTime? expiresAt;
  final DateTime? revokedAt;
  final DateTime? lastUsedAt;

  bool get revoked => revokedAt != null;

  bool expired(DateTime now) => expiresAt?.isBefore(now) ?? false;
}

/// Response of `GET /api/access-tokens`.
class AccessTokenList {
  const AccessTokenList({
    required this.tokens,
    required this.projects,
    required this.mcpUrl,
  });

  factory AccessTokenList.fromJson(Object? json) => switch (json) {
    {
      'tokens': List<Object?> tokens,
      'projects': List<Object?> projects,
      'mcpUrl': String mcpUrl,
    } =>
      AccessTokenList(
        tokens: [for (final token in tokens) AccessToken.fromJson(token)],
        projects: [
          for (final project in projects) AccessTokenProject.fromJson(project),
        ],
        mcpUrl: mcpUrl,
      ),
    _ => throw ApiFormatException.shape('AccessTokenListResponse'),
  };

  final List<AccessToken> tokens;

  /// The projects a new token can be limited to.
  final List<AccessTokenProject> projects;

  /// Address of the MCP endpoint as tools outside reach it.
  final String mcpUrl;
}

/// Response of `POST /api/access-tokens`: the only time the token itself is returned.
class CreatedAccessToken {
  const CreatedAccessToken({required this.accessToken, required this.token});

  factory CreatedAccessToken.fromJson(Object? json) => switch (json) {
    {'accessToken': final Object? accessToken, 'token': String token} =>
      CreatedAccessToken(
        accessToken: AccessToken.fromJson(accessToken),
        token: token,
      ),
    _ => throw ApiFormatException.shape('CreateAccessTokenResponse'),
  };

  final AccessToken accessToken;
  final String token;
}

/// How the common MCP clients are configured for this server (like the web app).
enum McpClient { claudeCode, claudeDesktop, cursor }

/// The command or configuration that connects [client] to [url] with [token].
String mcpSnippet(McpClient client, String url, String token) {
  final header = 'Bearer $token';
  const encoder = JsonEncoder.withIndent('  ');
  return switch (client) {
    McpClient.claudeCode =>
      'claude mcp add --transport http hello-orca $url --header "Authorization: $header"',
    // Claude Desktop starts local servers only; `mcp-remote` bridges to the HTTP endpoint. The header value goes
    // through the environment because Desktop on Windows splits arguments at spaces.
    McpClient.claudeDesktop => encoder.convert({
      'mcpServers': {
        'hello-orca': {
          'command': 'npx',
          'args': [
            '-y',
            'mcp-remote',
            url,
            '--header',
            r'Authorization:${ORCA_AUTH}',
            if (url.startsWith('http:')) '--allow-http',
          ],
          'env': {'ORCA_AUTH': header},
        },
      },
    }),
    McpClient.cursor => encoder.convert({
      'mcpServers': {
        'hello-orca': {
          'url': url,
          'headers': {'Authorization': header},
        },
      },
    }),
  };
}
