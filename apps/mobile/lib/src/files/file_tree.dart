import 'package:orca_mobile/src/api/models/files.dart';

/// A sub-folder in a folder listing, with the number of files below it.
class FolderEntry {
  const FolderEntry({
    required this.name,
    required this.path,
    required this.fileCount,
  });

  final String name;

  /// Path of the folder with a trailing slash, e.g. `board/2026-12-08/`.
  final String path;
  final int fileCount;
}

/// What a folder contains: sub-folders (alphabetical) and files (newest first).
class FolderListing {
  const FolderListing({required this.folders, required this.files});

  final List<FolderEntry> folders;
  final List<ProjectFile> files;

  bool get isEmpty => folders.isEmpty && files.isEmpty;
}

/// The contents of the folder [prefix] (`''` = top level, otherwise ending with `/`). Folders arise from the paths.
FolderListing listFolder(List<ProjectFile> all, String prefix) {
  final counts = <String, int>{};
  final files = <ProjectFile>[];
  for (final file in all) {
    if (!file.path.startsWith(prefix)) {
      continue;
    }
    final rest = file.path.substring(prefix.length);
    final slash = rest.indexOf('/');
    if (slash == -1) {
      files.add(file);
    } else {
      final name = rest.substring(0, slash);
      counts[name] = (counts[name] ?? 0) + 1;
    }
  }
  final names = counts.keys.toList()
    ..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));
  files.sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
  return FolderListing(
    folders: [
      for (final name in names)
        FolderEntry(
          name: name,
          path: '$prefix$name/',
          fileCount: counts[name]!,
        ),
    ],
    files: files,
  );
}

/// The parent folder of [prefix] (`'a/b/'` → `'a/'`, `'a/'` → `''`).
String parentFolder(String prefix) {
  if (prefix.isEmpty) {
    return '';
  }
  final trimmed = prefix.substring(0, prefix.length - 1);
  final slash = trimmed.lastIndexOf('/');
  return slash == -1 ? '' : trimmed.substring(0, slash + 1);
}

/// Every folder of the project (without trailing slash), alphabetical.
List<String> allFolders(List<ProjectFile> files) {
  final folders = <String>{};
  for (final file in files) {
    for (
      var slash = file.path.lastIndexOf('/');
      slash > 0;
      slash = file.path.lastIndexOf('/', slash - 1)
    ) {
      folders.add(file.path.substring(0, slash));
    }
  }
  return folders.toList()
    ..sort((a, b) => a.toLowerCase().compareTo(b.toLowerCase()));
}

/// Whether a file or folder has the path [path].
bool pathExists(List<ProjectFile> files, String path) =>
    files.any((file) => file.path == path || file.path.startsWith('$path/'));

/// File size for humans: `512 B`, `12 KB`, `3.4 MB`.
String formatBytes(int bytes) {
  if (bytes < 1024) {
    return '$bytes B';
  }
  if (bytes < 1024 * 1024) {
    return '${(bytes / 1024).round()} KB';
  }
  if (bytes < 1024 * 1024 * 1024) {
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }
  return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(1)} GB';
}
