import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/core/wire.dart';

/// Who last wrote a file or board element (`FileAuthor`): a human or an agent in a job.
class FileAuthor {
  const FileAuthor({required this.name, required this.agent, this.jobNumber});

  factory FileAuthor.fromJson(Object? json) => switch (json) {
    {'kind': 'user', 'name': String name} => FileAuthor(
      name: name,
      agent: false,
    ),
    {'kind': 'agent', 'name': String name, 'jobNumber': int jobNumber} =>
      FileAuthor(name: name, agent: true, jobNumber: jobNumber),
    _ => throw ApiFormatException.shape('FileAuthor'),
  };

  final String name;
  final bool agent;

  /// Number of the job for an agent.
  final int? jobNumber;
}

/// A file in Files (`ProjectFile`, without content).
class ProjectFile {
  const ProjectFile({
    required this.id,
    required this.path,
    required this.mimeType,
    required this.sizeBytes,
    required this.updatedBy,
    required this.updatedAt,
  });

  factory ProjectFile.fromJson(Object? json) => switch (json) {
    {
      'id': String id,
      'path': String path,
      'mimeType': String mimeType,
      'sizeBytes': int sizeBytes,
      'updatedBy': Object? updatedBy,
      'updatedAt': String updatedAt,
    }
        when isUuid(id) &&
            path.isNotEmpty &&
            sizeBytes >= 0 &&
            isIsoTimestamp(updatedAt) =>
      ProjectFile(
        id: id,
        path: path,
        mimeType: mimeType,
        sizeBytes: sizeBytes,
        updatedBy: FileAuthor.fromJson(updatedBy),
        updatedAt: parseIsoTimestamp(updatedAt),
      ),
    _ => throw ApiFormatException.shape('ProjectFile'),
  };

  final String id;

  /// Relative path, e.g. `drafts/logo-v2.png`; folders arise from the path.
  final String path;
  final String mimeType;
  final int sizeBytes;
  final FileAuthor updatedBy;
  final DateTime updatedAt;

  /// File name without folders.
  String get name => path.substring(path.lastIndexOf('/') + 1);

  bool get isImage =>
      mimeType.startsWith('image/') && mimeType != 'image/svg+xml';

  /// Text the app can show directly (plain text, Markdown, JSON, code …).
  bool get isText =>
      mimeType.startsWith('text/') ||
      mimeType == 'application/json' ||
      mimeType == 'application/xml' ||
      mimeType == 'application/x-yaml' ||
      mimeType == 'application/yaml' ||
      mimeType == 'image/svg+xml';
}

/// Response of `GET .../files` (`ProjectFileListResponse`).
class ProjectFileListResponse {
  const ProjectFileListResponse({
    required this.files,
    required this.usedBytes,
    required this.quotaBytes,
  });

  factory ProjectFileListResponse.fromJson(Object? json) => switch (json) {
    {
      'files': List<Object?> files,
      'usedBytes': int usedBytes,
      'quotaBytes': int quotaBytes,
    } =>
      ProjectFileListResponse(
        files: files.map(ProjectFile.fromJson).toList(),
        usedBytes: usedBytes,
        quotaBytes: quotaBytes,
      ),
    _ => throw ApiFormatException.shape('ProjectFileListResponse'),
  };

  final List<ProjectFile> files;
  final int usedBytes;
  final int quotaBytes;
}
