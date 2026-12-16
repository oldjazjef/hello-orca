import 'package:image_picker/image_picker.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/ui/composer.dart';
import 'package:orca_mobile/src/chat/pending_file.dart';

/// Woher ein Foto kommt.
enum PhotoSource { camera, gallery }

/// Fragt, ob ein Foto aufgenommen oder aus der Galerie gewählt wird, und liefert die gewählten Bilder (verkleinert auf
/// höchstens 2560 Pixel, damit sie unter der Grenze des Servers bleiben). Leer, wenn abgebrochen.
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
            title: const Text('Foto aufnehmen'),
            onTap: () => Navigator.of(sheetContext).pop(PhotoSource.camera),
          ),
          ListTile(
            key: const Key('photo-gallery'),
            leading: const Icon(Icons.photo_library_outlined),
            title: const Text('Aus der Galerie wählen'),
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
