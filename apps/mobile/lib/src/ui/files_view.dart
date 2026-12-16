import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/files/file_tree.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';
import 'package:share_plus/share_plus.dart';

/// Loads the list of the project's Files.
typedef FilesLoader = Future<ProjectFileListResponse> Function();

/// Loads the bytes of a file (cached by the caller).
typedef FileBytesLoader = Future<Uint8List> Function(String fileId);

/// Files of a project (read only): folders, files with image thumbnails, preview, share or open in another app.
class FilesView extends StatefulWidget {
  const FilesView({required this.load, required this.bytes, super.key});

  final FilesLoader load;
  final FileBytesLoader bytes;

  @override
  State<FilesView> createState() => _FilesViewState();
}

class _FilesViewState extends State<FilesView> {
  late Future<ProjectFileListResponse> _files = widget.load();
  String _prefix = '';

  Future<void> _reload() async {
    final next = widget.load();
    setState(() => _files = next);
    try {
      await next;
    } on OrcaException {
      // Shown by the FutureBuilder.
    }
  }

  void _open(ProjectFile file) {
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
                  leading: Icon(Icons.folder, color: colors.primary),
                  title: Text(folder.name),
                  subtitle: Text(l10n.filesFolderCount(folder.fileCount)),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => setState(() => _prefix = folder.path),
                ),
              for (final file in listing.files)
                ListTile(
                  leading: _Thumbnail(file: file, bytes: widget.bytes),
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
                  onTap: () => _open(file),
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
