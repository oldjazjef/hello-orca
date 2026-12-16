import 'package:image_picker/image_picker.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';

/// Where a photo comes from.
enum PhotoSource { camera, gallery }

/// Asks whether to take a photo or choose one from the gallery, and returns the chosen images (scaled down to
/// at most 2560 pixels so that they stay under the server's limit). Empty if cancelled.
Future<List<PendingFile>> pickPhotos(
  BuildContext context, {
  ImagePicker? picker,
}) async {
  final source = await showModalBottomSheet<PhotoSource>(
    context: context,
    showDragHandle: true,
    builder: (sheetContext) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ListTile(
            key: const Key('photo-camera'),
            leading: const Icon(Icons.photo_camera_outlined),
            title: Text(AppLocalizations.of(sheetContext).photoTake),
            onTap: () => Navigator.of(sheetContext).pop(PhotoSource.camera),
          ),
          ListTile(
            key: const Key('photo-gallery'),
            leading: const Icon(Icons.photo_library_outlined),
            title: Text(AppLocalizations.of(sheetContext).photoFromGallery),
            onTap: () => Navigator.of(sheetContext).pop(PhotoSource.gallery),
          ),
        ],
      ),
    ),
  );
  if (source == null) {
    return const <PendingFile>[];
  }
  final images = ImagePicker();
  final active = picker ?? images;
  const maxSize = 2560.0;
  const quality = 85;
  final picked = switch (source) {
    PhotoSource.camera => [
      ?await active.pickImage(
        source: ImageSource.camera,
        maxWidth: maxSize,
        maxHeight: maxSize,
        imageQuality: quality,
      ),
    ],
    PhotoSource.gallery => await active.pickMultiImage(
      maxWidth: maxSize,
      maxHeight: maxSize,
      imageQuality: quality,
      limit: messageFilesMax,
    ),
  };
  return [
    for (final file in picked)
      (name: file.name, bytes: await file.readAsBytes()),
  ];
}
