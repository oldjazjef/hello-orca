import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Rolle eines Benutzers in einem Workspace (`WorkspaceRole`).
enum WorkspaceRole {
  owner('owner'),
  admin('admin'),
  member('member');

  const WorkspaceRole(this.wire);

  final String wire;

  static WorkspaceRole fromWire(String value) =>
      enumFromWire(values, value, 'WorkspaceRole', (role) => role.wire);
}

/// Signed-in user (`UserProfile`, response of `/api/auth/me` and `/api/auth/login`).
class UserProfile {
  const UserProfile({
    required this.id,
    required this.email,
    required this.displayName,
    required this.isInstanceAdmin,
  });

  factory UserProfile.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'email': String email,
      'displayName': String displayName,
      'isInstanceAdmin': bool isInstanceAdmin,
    }
        when isUuid(id) =>
      UserProfile(
        id: id,
        email: email,
        displayName: displayName,
        isInstanceAdmin: isInstanceAdmin,
      ),
    _ => throw ApiFormatException.shape('UserProfile'),
  };

  final String id;
  final String email;
  final String displayName;
  final bool isInstanceAdmin;
}

/// Workspace from the point of view of a member (`WorkspaceSummary`).
class WorkspaceSummary {
  const WorkspaceSummary({
    required this.id,
    required this.name,
    required this.role,
  });

  factory WorkspaceSummary.fromJson(Object? json) => switch (json) {
    {'id': String id, 'name': String name, 'role': String role}
        when isUuid(id) =>
      WorkspaceSummary(id: id, name: name, role: WorkspaceRole.fromWire(role)),
    _ => throw ApiFormatException.shape('WorkspaceSummary'),
  };

  final String id;
  final String name;
  final WorkspaceRole role;
}

/// Response of `GET /api/workspaces`.
class WorkspaceListResponse {
  const WorkspaceListResponse({required this.workspaces});

  factory WorkspaceListResponse.fromJson(Object? json) => switch (json) {
    {'workspaces': List<Object?> workspaces} => WorkspaceListResponse(
      workspaces: workspaces.map(WorkspaceSummary.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('WorkspaceListResponse'),
  };

  final List<WorkspaceSummary> workspaces;
}

/// Body of `POST /api/auth/login` (`LoginRequest`).
class LoginRequest {
  const LoginRequest({required this.email, required this.password});

  final String email;
  final String password;

  /// `client: app` marks the session as a mobile app session (remote work, see `Project.remoteWorkAllowed`).
  Map<String, Object?> toJson() => {
    'email': email,
    'password': password,
    'client': 'app',
  };
}
