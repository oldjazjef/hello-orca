import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/files/file_tree.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/references_view.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:share_plus/share_plus.dart';

/// Loads the list of the project's Files.
typedef FilesLoader = Future<ProjectFileListResponse> Function();

/// Loads the bytes of a file (cached by the caller).
typedef FileBytesLoader = Future<Uint8List> Function(String fileId);

/// Builds a ZIP of the selected files (by ID) and folders (paths without trailing slash).
typedef ZipBuilder = Future<Uint8List> Function(
  List<String> fileIds,
  List<String> folders,
);

/// Files of a project: folders, files with image thumbnails, preview, share or open in another app. A long press
/// starts a selection for a ZIP download (only with [zip]; read-only projects have none), the second tab shows the
/// references.
class FilesView extends StatefulWidget {
  const FilesView({
    required this.load,
    required this.bytes,
    this.loadReferences,
    this.zip,
    super.key,
  });

  final FilesLoader load;
  final FileBytesLoader bytes;

  /// Loads the references; without it there is no references tab.
  final ReferencesLoader? loadReferences;

  /// Builds the ZIP of a selection; `null` = no selecting (read-only project).
  final ZipBuilder? zip;

  @override
  State<FilesView> createState() => _FilesViewState();
}

class _FilesViewState extends State<FilesView> {
  late Future<ProjectFileListResponse> _files = widget.load();
  String _prefix = '';
  bool _references = false;

  /// Selected file IDs and folder paths (with trailing slash); empty = not selecting.
  final Set<String> _selectedFiles = <String>{};
  final Set<String> _selectedFolders = <String>{};
  bool _zipping = false;

  bool get _selecting =>
      _selectedFiles.isNotEmpty || _selectedFolders.isNotEmpty;

  void _toggleFile(String id) => setState(() {
    if (!_selectedFiles.remove(id)) {
      _selectedFiles.add(id);
    }
  });

  void _toggleFolder(String path) => setState(() {
    if (!_selectedFolders.remove(path)) {
      _selectedFolders.add(path);
    }
  });

  void _clearSelection() => setState(() {
    _selectedFiles.clear();
    _selectedFolders.clear();
  });

  Future<void> _downloadZip() async {
    final zip = widget.zip;
    if (zip == null || _zipping) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final box = context.findRenderObject() as RenderBox?;
    setState(() => _zipping = true);
    try {
      final data = await zip(_selectedFiles.toList(), [
        for (final path in _selectedFolders) path.substring(0, path.length - 1),
      ]);
      await SharePlus.instance.share(
        ShareParams(
          files: [
            XFile.fromData(
              data,
              mimeType: 'application/zip',
              name: 'hello-orca-files.zip',
            ),
          ],
          fileNameOverrides: const ['hello-orca-files.zip'],
          sharePositionOrigin: box == null
              ? null
              : box.localToGlobal(Offset.zero) & box.size,
        ),
      );
      _clearSelection();
    } on OrcaException catch (exception) {
      messenger.showSnackBar(
        SnackBar(content: Text(localizedErrorText(l10n, exception))),
      );
    } on Object {
      messenger.showSnackBar(SnackBar(content: Text(l10n.filesZipFailed)));
    } finally {
      if (mounted) {
        setState(() => _zipping = false);
      }
    }
  }

  Future<void> _reload() async {
    final next = widget.load();
    setState(() => _files = next);
    try {
      await next;
    } on OrcaException {
      // Shown by the FutureBuilder.
    }
  }

  void _open(ProjectFile file, List<ProjectFile> siblings) {
    if (file.isImage) {
      final images = [
        for (final sibling in siblings)
          if (sibling.isImage) sibling,
      ];
      unawaited(
        openImageGallery(context, [
          for (final image in images)
            GalleryImage(
              id: image.id,
              name: image.name,
              loader: widget.bytes,
              mimeType: image.mimeType,
            ),
        ], images.indexOf(file)),
      );
      return;
    }
    unawaited(
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => FilePreviewScreen(file: file, bytes: widget.bytes),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final loadReferences = widget.loadReferences;
    if (loadReferences == null) {
      return _buildFiles(context);
    }
    final l10n = AppLocalizations.of(context);
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: SegmentedButton<bool>(
            key: const Key('files-tabs'),
            showSelectedIcon: false,
            segments: [
              ButtonSegment(value: false, label: Text(l10n.filesTabFiles)),
              ButtonSegment(value: true, label: Text(l10n.filesTabReferences)),
            ],
            selected: {_references},
            onSelectionChanged: (value) => setState(() {
              _references = value.first;
              _clearSelection();
            }),
          ),
        ),
        Expanded(
          child: _references
              ? ReferencesView(load: loadReferences, bytes: widget.bytes)
              : _buildFiles(context),
        ),
      ],
    );
  }

  Widget _buildFiles(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return FutureBuilder<ProjectFileListResponse>(
      future: _files,
      builder: (context, snapshot) {
        final error = snapshot.error;
        if (error != null) {
          return ErrorRetry(
            message: error is OrcaException
                ? localizedErrorText(l10n, error)
                : l10n.filesLoadFailed,
            onRetry: () => unawaited(_reload()),
          );
        }
        final data = snapshot.data;
        if (data == null) {
          return const Center(child: CircularProgressIndicator());
        }
        // A folder that no longer exists (files deleted meanwhile) falls back to the top level.
        final prefix = data.files.any((file) => file.path.startsWith(_prefix))
            ? _prefix
            : '';
        final listing = listFolder(data.files, prefix);
        return RefreshIndicator(
          onRefresh: _reload,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.only(bottom: 24),
            children: [
              if (_selecting)
                _SelectionBar(
                  count: _selectedFiles.length + _selectedFolders.length,
                  zipping: _zipping,
                  onClear: _clearSelection,
                  onSelectAll: () => setState(() {
                    _selectedFiles.addAll(listing.files.map((f) => f.id));
                    _selectedFolders.addAll(listing.folders.map((f) => f.path));
                  }),
                  onZip: _downloadZip,
                )
              else
                _PathBar(
                  prefix: prefix,
                  onUp: prefix.isEmpty
                      ? null
                      : () => setState(() => _prefix = parentFolder(prefix)),
                  usage: l10n.filesUsage(
                    formatBytes(data.usedBytes),
                    formatBytes(data.quotaBytes),
                  ),
                ),
              if (listing.isEmpty)
                Padding(
                  padding: const EdgeInsets.all(32),
                  child: Text(
                    prefix.isEmpty ? l10n.filesEmpty : l10n.filesFolderEmpty,
                    textAlign: TextAlign.center,
                    style: TextStyle(color: colors.mutedForeground),
                  ),
                ),
              for (final folder in listing.folders)
                ListTile(
                  leading: _selecting
                      ? Checkbox(
                          value: _selectedFolders.contains(folder.path),
                          onChanged: (_) => _toggleFolder(folder.path),
                        )
                      : Icon(Icons.folder, color: colors.primary),
                  title: Text(folder.name),
                  subtitle: Text(l10n.filesFolderCount(folder.fileCount)),
                  trailing: _selecting ? null : const Icon(Icons.chevron_right),
                  onTap: _selecting
                      ? () => _toggleFolder(folder.path)
                      : () => setState(() => _prefix = folder.path),
                  onLongPress: widget.zip == null || _selecting
                      ? null
                      : () => _toggleFolder(folder.path),
                ),
              for (final file in listing.files)
                ListTile(
                  leading: _selecting
                      ? Checkbox(
                          value: _selectedFiles.contains(file.id),
                          onChanged: (_) => _toggleFile(file.id),
                        )
                      : _Thumbnail(file: file, bytes: widget.bytes),
                  title: Text(
                    file.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: Text(
                    '${formatBytes(file.sizeBytes)} · ${_author(l10n, file.updatedBy)} · '
                    '${dateLabel(file.updatedAt, Localizations.localeOf(context).toLanguageTag())}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  onTap: _selecting
                      ? () => _toggleFile(file.id)
                      : () => _open(file, listing.files),
                  onLongPress: widget.zip == null || _selecting
                      ? null
                      : () => _toggleFile(file.id),
                ),
            ],
          ),
        );
      },
    );
  }
}

String _author(AppLocalizations l10n, FileAuthor author) {
  final number = author.jobNumber;
  return author.agent && number != null
      ? l10n.filesByAgent(author.name, number)
      : author.name;
}

/// Replaces the path bar while files are selected: count, select all, ZIP download, cancel.
class _SelectionBar extends StatelessWidget {
  const _SelectionBar({
    required this.count,
    required this.zipping,
    required this.onClear,
    required this.onSelectAll,
    required this.onZip,
  });

  final int count;
  final bool zipping;
  final VoidCallback onClear;
  final VoidCallback onSelectAll;
  final VoidCallback onZip;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 4, 8, 4),
      child: Row(
        key: const Key('files-selection-bar'),
        children: [
          IconButton(
            tooltip: l10n.filesClearSelection,
            onPressed: onClear,
            icon: const Icon(Icons.close),
          ),
          Expanded(
            child: Text(
              l10n.filesSelectedCount(count),
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          ),
          IconButton(
            tooltip: l10n.filesSelectAll,
            onPressed: onSelectAll,
            icon: const Icon(Icons.select_all),
          ),
          if (zipping)
            const Padding(
              padding: EdgeInsets.all(12),
              child: SizedBox.square(
                dimension: 20,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            )
          else
            IconButton(
              key: const Key('files-zip'),
              tooltip: l10n.filesDownloadZip,
              onPressed: onZip,
              icon: const Icon(Icons.archive_outlined),
            ),
        ],
      ),
    );
  }
}

class _PathBar extends StatelessWidget {
  const _PathBar({
    required this.prefix,
    required this.onUp,
    required this.usage,
  });

  final String prefix;
  final VoidCallback? onUp;
  final String usage;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 4, 16, 4),
      child: Row(
        children: [
          IconButton(
            tooltip: l10n.filesUp,
            onPressed: onUp,
            icon: const Icon(Icons.arrow_upward),
          ),
          Expanded(
            child: Text(
              '/$prefix',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          ),
          Text(
            usage,
            style: TextStyle(color: colors.mutedForeground, fontSize: 12),
          ),
        ],
      ),
    );
  }
}

IconData _iconFor(ProjectFile file) {
  if (file.isImage) {
    return Icons.image_outlined;
  }
  if (file.isText) {
    return Icons.description_outlined;
  }
  if (file.mimeType == 'application/pdf') {
    return Icons.picture_as_pdf_outlined;
  }
  return Icons.insert_drive_file_outlined;
}

class _Thumbnail extends StatelessWidget {
  const _Thumbnail({required this.file, required this.bytes});

  final ProjectFile file;
  final FileBytesLoader bytes;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final fallback = Icon(_iconFor(file), color: colors.mutedForeground);
    // Thumbnails only for smaller images, so that a folder of photos does not download megabytes.
    if (!file.isImage || file.sizeBytes > 3 * 1024 * 1024) {
      return SizedBox.square(dimension: 44, child: Center(child: fallback));
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(6),
      child: SizedBox.square(
        dimension: 44,
        child: FutureBuilder<Uint8List>(
          future: bytes(file.id),
          builder: (context, snapshot) {
            final data = snapshot.data;
            return data == null
                ? Center(child: fallback)
                : Image.memory(
                    data,
                    fit: BoxFit.cover,
                    cacheWidth: 132,
                    errorBuilder: (_, _, _) => Center(child: fallback),
                  );
          },
        ),
      ),
    );
  }
}

/// Largest text file the preview shows.
const int _maxTextPreviewBytes = 512 * 1024;

/// Preview of a file: images zoomable, text as text, otherwise an icon. Share hands the file to other apps.
class FilePreviewScreen extends StatefulWidget {
  const FilePreviewScreen({required this.file, required this.bytes, super.key});

  final ProjectFile file;
  final FileBytesLoader bytes;

  @override
  State<FilePreviewScreen> createState() => _FilePreviewScreenState();
}

class _FilePreviewScreenState extends State<FilePreviewScreen> {
  late final Future<Uint8List> _bytes = widget.bytes(widget.file.id);

  Future<void> _share() async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final box = context.findRenderObject() as RenderBox?;
    try {
      final data = await _bytes;
      await SharePlus.instance.share(
        ShareParams(
          files: [
            XFile.fromData(
              data,
              mimeType: widget.file.mimeType,
              name: widget.file.name,
            ),
          ],
          fileNameOverrides: [widget.file.name],
          sharePositionOrigin: box == null
              ? null
              : box.localToGlobal(Offset.zero) & box.size,
        ),
      );
    } on Object {
      messenger.showSnackBar(SnackBar(content: Text(l10n.filesShareFailed)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final file = widget.file;
    return Scaffold(
      appBar: AppBar(
        title: Text(file.name, overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            tooltip: l10n.filesShare,
            icon: const Icon(Icons.ios_share),
            onPressed: () => unawaited(_share()),
          ),
        ],
      ),
      body: FutureBuilder<Uint8List>(
        future: _bytes,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return Center(child: Text(l10n.filesLoadFailed));
          }
          final data = snapshot.data;
          if (data == null) {
            return const Center(child: CircularProgressIndicator());
          }
          if (file.isImage) {
            return InteractiveViewer(
              maxScale: 8,
              child: Center(
                child: Image.memory(
                  data,
                  errorBuilder: (_, _, _) => Text(l10n.imageLoadFailed),
                ),
              ),
            );
          }
          if (file.isText && data.length <= _maxTextPreviewBytes) {
            return SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: SelectableText(
                utf8.decode(data, allowMalformed: true),
                style: const TextStyle(fontFamily: 'monospace', fontSize: 13),
              ),
            );
          }
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(32),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(_iconFor(file), size: 56, color: colors.mutedForeground),
                  const SizedBox(height: 12),
                  Text(file.path, textAlign: TextAlign.center),
                  const SizedBox(height: 4),
                  Text(
                    '${file.mimeType} · ${formatBytes(file.sizeBytes)}',
                    style: TextStyle(color: colors.mutedForeground),
                  ),
                  const SizedBox(height: 16),
                  Text(
                    l10n.filesNoPreview,
                    style: TextStyle(color: colors.mutedForeground),
                  ),
                  const SizedBox(height: 16),
                  FilledButton.icon(
                    onPressed: () => unawaited(_share()),
                    icon: const Icon(Icons.ios_share),
                    label: Text(l10n.filesShare),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}
