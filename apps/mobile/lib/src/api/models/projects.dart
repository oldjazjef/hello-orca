import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// `remoteWorkAllowed` of a project; older servers do not send it and know no restriction.
bool _remoteWorkAllowed(Map<Object?, Object?> json) =>
    switch (json['remoteWorkAllowed']) {
      final bool allowed => allowed,
      null => true,
      _ => throw ApiFormatException.shape('Project'),
    };

/// Project of a workspace (`Project`).
class Project {
  const Project({
    required this.id,
    required this.workspaceId,
    required this.name,
    required this.description,
    required this.createdAt,
    required this.archivedAt,
    this.remoteWorkAllowed = true,
  });

  factory Project.fromJson(Object? json) => switch (json) {
    final Map<Object?, Object?> map &&
            {
              'id': String id,
              'workspaceId': String workspaceId,
              'name': String name,
              'description': String description,
              'createdAt': String createdAt,
              'archivedAt': String? archivedAt,
            }
        when isUuid(id) &&
            isUuid(workspaceId) &&
            isIsoTimestamp(createdAt) &&
            (archivedAt == null || isIsoTimestamp(archivedAt)) =>
      Project(
        id: id,
        workspaceId: workspaceId,
        name: name,
        description: description,
        createdAt: parseIsoTimestamp(createdAt),
        archivedAt: archivedAt == null ? null : parseIsoTimestamp(archivedAt),
        // Older servers do not send the field; they know no restriction.
        remoteWorkAllowed: _remoteWorkAllowed(map),
      ),
    _ => throw ApiFormatException.shape('Project'),
  };

  final String id;
  final String workspaceId;
  final String name;
  final String description;
  final DateTime createdAt;
  final DateTime? archivedAt;

  /// Work from the app is allowed. If `false`, the project is read-only here; the server rejects every change.
  final bool remoteWorkAllowed;

  bool get isArchived => archivedAt != null;
}

/// Response of `GET /api/workspaces/:id/projects`.
class ProjectListResponse {
  const ProjectListResponse({required this.projects});

  factory ProjectListResponse.fromJson(Object? json) => switch (json) {
    {'projects': List<Object?> projects} => ProjectListResponse(
      projects: projects.map(Project.fromJson).toList(),
    ),
    _ => throw ApiFormatException.shape('ProjectListResponse'),
  };

  final List<Project> projects;
}
