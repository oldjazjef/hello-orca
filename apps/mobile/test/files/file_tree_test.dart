import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/files/file_tree.dart';

import '../support/fixtures.dart';

int _next = 0;

ProjectFile file(
  String path, {
  String updatedAt = timestamp,
  String mimeType = 'image/png',
}) => ProjectFile.fromJson({
  'id': 'f2647586-97a8-4bac-8da4-${(_next++).toString().padLeft(12, '0')}',
  'projectId': projectId,
  'path': path,
  'mimeType': mimeType,
  'sizeBytes': 10,
  'sha256': 'a' * 64,
  'updatedBy': {
    'kind': 'agent',
    'jobId': null,
    'jobNumber': 3,
    'name': 'Design',
  },
  'createdAt': timestamp,
  'updatedAt': updatedAt,
});

void main() {
  final files = [
    file('readme.md', mimeType: 'text/markdown'),
    file('board/2026-12-08/a.png'),
    file('board/2026-12-08/b.png', updatedAt: '2026-01-03T00:00:00.000Z'),
    file('Chat/x.png'),
    file('board/c.png'),
  ];

  test('the top level shows folders with file counts and its own files', () {
    final listing = listFolder(files, '');
    expect(listing.folders.map((folder) => (folder.name, folder.fileCount)), [
      ('board', 3),
      ('Chat', 1),
    ]);
    expect(listing.files.map((file) => file.name), ['readme.md']);
  });

  test('a sub-folder lists newest files first', () {
    final listing = listFolder(files, 'board/2026-12-08/');
    expect(listing.folders, isEmpty);
    expect(listing.files.map((file) => file.name), ['b.png', 'a.png']);
  });

  test('parent folders and sizes', () {
    expect(parentFolder('board/2026-12-08/'), 'board/');
    expect(parentFolder('board/'), '');
    expect(parentFolder(''), '');
    expect(formatBytes(512), '512 B');
    expect(formatBytes(12 * 1024), '12 KB');
    expect(formatBytes(3565158), '3.4 MB');
  });

  test('file kinds and authors', () {
    expect(files.first.isText, isTrue);
    expect(files[1].isImage, isTrue);
    expect(files[1].updatedBy.agent, isTrue);
    expect(files[1].updatedBy.jobNumber, 3);
  });
}
