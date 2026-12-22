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
    this.references = const {},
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
        // Older servers do not send which references use a file.
        references: _referencesByFile(json['references']),
      ),
    _ => throw ApiFormatException.shape('ProjectFileListResponse'),
  };

  final List<ProjectFile> files;
  final int usedBytes;
  final int quotaBytes;

  /// Names of the references that use a file, by file ID.
  final Map<String, List<String>> references;

  /// Names of the references that use a file below the folder [prefix] (ending with `/`).
  List<String> referencesBelow(String prefix) => {
    for (final file in files)
      if (file.path.startsWith(prefix)) ...?references[file.id],
  }.toList()..sort();
}

Map<String, List<String>> _referencesByFile(Object? json) {
  final names = <String, List<String>>{};
  if (json is List<Object?>) {
    for (final use in json) {
      if (use case {'fileId': final String fileId, 'name': final String name}) {
        (names[fileId] ??= []).add(name);
      }
    }
  }
  return names;
}

/// A file or folder with its complete new path (`MoveItem`); renaming is a move within the same folder.
class MoveItem {
  const MoveItem.file({required String this.fileId, required this.to})
    : from = null;

  /// [from] and [to] without a trailing slash.
  const MoveItem.folder({required String this.from, required this.to})
    : fileId = null;

  final String? fileId;
  final String? from;
  final String to;

  Map<String, Object?> toJson() => fileId == null
      ? {'kind': 'folder', 'from': from, 'to': to}
      : {'kind': 'file', 'fileId': fileId, 'to': to};
}

/// Response of `POST .../files/move` (`MoveFilesResponse`).
class MoveFilesResponse {
  const MoveFilesResponse({
    required this.movedFiles,
    required this.updatedReferences,
  });

  factory MoveFilesResponse.fromJson(Object? json) => switch (json) {
    {
      'movedFiles': int movedFiles,
      'updatedReferences': List<Object?> updated,
    } =>
      MoveFilesResponse(
        movedFiles: movedFiles,
        updatedReferences: [
          for (final reference in updated)
            if (reference case {'name': String name}) name,
        ],
      ),
    _ => throw ApiFormatException.shape('MoveFilesResponse'),
  };

  final int movedFiles;

  /// Names of the references whose paths were updated.
  final List<String> updatedReferences;
}
