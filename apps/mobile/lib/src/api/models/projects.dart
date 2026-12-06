import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Projekt eines Workspaces (`Project`).
class Project {
  const Project({
    required this.id,
    required this.workspaceId,
    required this.name,
    required this.description,
    required this.createdAt,
    required this.archivedAt,
  });

  factory Project.fromJson(Object? json) => switch (json) {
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
      ),
    _ => throw ApiFormatException.shape('Project'),
  };

  final String id;
  final String workspaceId;
  final String name;
  final String description;
  final DateTime createdAt;
  final DateTime? archivedAt;

  bool get isArchived => archivedAt != null;
}

/// Antwort von `GET /api/workspaces/:id/projects`.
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
