import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/files/file_tree.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// A file or folder (path without trailing slash) that is renamed or moved.
class MoveSource {
  const MoveSource.file(ProjectFile file, {required this.references})
    : _file = file,
      _folder = null;

  const MoveSource.folder(String path, {required this.references})
    : _file = null,
      _folder = path;

  final ProjectFile? _file;
  final String? _folder;

  /// Names of the references that use it.
  final List<String> references;

  bool get isFolder => _folder != null;
  String get path => _folder ?? _file!.path;
  String get name => path.substring(path.lastIndexOf('/') + 1);

  /// Folder it lies in (`''` = top level).
  String get folder =>
      path.contains('/') ? path.substring(0, path.lastIndexOf('/')) : '';

  MoveItem to(String target) => switch (_file) {
    final file? => MoveItem.file(fileId: file.id, to: target),
    null => MoveItem.folder(from: path, to: target),
  };
}

String _join(String folder, String name) =>
    folder.isEmpty ? name : '$folder/$name';

/// Asks for a new name; `null` = cancelled or unchanged.
Future<List<MoveItem>?> askRename(
  BuildContext context,
  MoveSource source,
  List<ProjectFile> files,
) => showDialog<List<MoveItem>>(
  context: context,
  builder: (_) => _MoveDialog(sources: [source], files: files, rename: true),
);

/// Asks for the target folder of [sources]; `null` = cancelled or unchanged.
Future<List<MoveItem>?> askMove(
  BuildContext context,
  List<MoveSource> sources,
  List<ProjectFile> files,
) => showDialog<List<MoveItem>>(
  context: context,
  builder: (_) => _MoveDialog(sources: sources, files: files, rename: false),
);

class _MoveDialog extends StatefulWidget {
  const _MoveDialog({
    required this.sources,
    required this.files,
    required this.rename,
  });

  final List<MoveSource> sources;
  final List<ProjectFile> files;
  final bool rename;

  @override
  State<_MoveDialog> createState() => _MoveDialogState();
}

class _MoveDialogState extends State<_MoveDialog> {
  late final TextEditingController _input = TextEditingController(
    text: widget.rename
        ? widget.sources.first.name
        : widget.sources.first.folder,
  );
  String? _error;

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  String get _folder => _input.text.trim().replaceAll(RegExp(r'^/+|/+$'), '');

  void _submit() {
    final l10n = AppLocalizations.of(context);
    final name = _input.text.trim();
    if (widget.rename && (name.isEmpty || name.contains('/'))) {
      setState(() => _error = l10n.filesRenameInvalid);
      return;
    }
    final items = <MoveItem>[];
    for (final source in widget.sources) {
      final target = widget.rename
          ? _join(source.folder, name)
          : _join(_folder, source.name);
      if (target == source.path) {
        continue;
      }
      if (source.isFolder && target.startsWith('${source.path}/')) {
        setState(() => _error = l10n.filesMoveInsideItself(source.name));
        return;
      }
      if (pathExists(widget.files, target)) {
        setState(() => _error = l10n.filesMoveExists(target));
        return;
      }
      items.add(source.to(target));
    }
    Navigator.of(context).pop(items.isEmpty ? null : items);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final references = {
      for (final source in widget.sources) ...source.references,
    }.join(', ');
    final moving = [
      for (final source in widget.sources)
        if (source.isFolder) '${source.path}/',
    ];
    final folders = [
      '',
      for (final folder in allFolders(widget.files))
        if (!moving.any('$folder/'.startsWith)) folder,
    ];
    return AlertDialog(
      title: Text(
        widget.rename
            ? l10n.filesRenameTitle(widget.sources.first.name)
            : l10n.filesMoveTitle(widget.sources.length),
      ),
      content: SizedBox(
        width: double.maxFinite,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            TextField(
              key: const Key('files-move-input'),
              controller: _input,
              autofocus: widget.rename,
              autocorrect: false,
              decoration: InputDecoration(
                labelText: widget.rename
                    ? l10n.filesNewName
                    : l10n.filesTargetFolder,
                errorText: _error,
                errorMaxLines: 4,
              ),
              onChanged: (_) => setState(() => _error = null),
              onSubmitted: (_) => _submit(),
            ),
            if (!widget.rename) ...[
              const SizedBox(height: 8),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final folder in folders)
                      ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(Icons.folder, color: colors.primary),
                        title: Text(
                          folder.isEmpty ? l10n.filesTopLevel : folder,
                        ),
                        selected: _folder == folder,
                        trailing: _folder == folder
                            ? const Icon(Icons.check)
                            : null,
                        onTap: () => setState(() {
                          _input.text = folder;
                          _error = null;
                        }),
                      ),
                  ],
                ),
              ),
            ],
            if (references.isNotEmpty) ...[
              const SizedBox(height: 12),
              Text(
                l10n.filesMoveReferences(references),
                style: TextStyle(color: colors.mutedForeground, fontSize: 13),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(MaterialLocalizations.of(context).cancelButtonLabel),
        ),
        FilledButton(
          key: const Key('files-move-submit'),
          onPressed: _submit,
          child: Text(widget.rename ? l10n.filesRename : l10n.filesMove),
        ),
      ],
    );
  }
}
