import 'dart:async';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/theme.dart';

export 'package:orca_mobile/src/ui/image_gallery.dart' show ImageLoader;

/// An image in the chat (e.g. a screenshot from an agent). Tapping shows it full screen with zoom; inside an
/// [ImageGallery] the other images of the gallery can be browsed there with swipes or arrows.
class ChatImage extends StatefulWidget {
  const ChatImage({
    required this.imageId,
    required this.fileName,
    required this.loader,
    this.previewLoader,
    this.maxHeight = 280,
    this.fit = BoxFit.contain,
    this.onTap,
    super.key,
  });

  /// Image ID for [loader] (attachment or file in Files).
  final String imageId;
  final String fileName;
  final ImageLoader loader;

  /// Loads a smaller version for the chat; the full-screen view still uses [loader].
  final ImageLoader? previewLoader;
  final double maxHeight;
  final BoxFit fit;

  /// Do something else instead of the full-screen view (e.g. open the thread).
  final VoidCallback? onTap;

  @override
  State<ChatImage> createState() => _ChatImageState();
}

class _ChatImageState extends State<ChatImage> {
  late Future<Uint8List> _bytes = _load();

  Future<Uint8List> _load() =>
      (widget.previewLoader ?? widget.loader)(widget.imageId);

  @override
  void didUpdateWidget(ChatImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageId != widget.imageId) {
      _bytes = _load();
    }
  }

  void _openFull() {
    final own = GalleryImage(
      id: widget.imageId,
      name: widget.fileName,
      loader: widget.loader,
    );
    final gallery = ImageGallery.maybeOf(context) ?? const <GalleryImage>[];
    final index = gallery.indexWhere((image) => image.id == widget.imageId);
    unawaited(
      index < 0
          ? openImageGallery(context, [own], 0)
          : openImageGallery(context, gallery, index),
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return FutureBuilder<Uint8List>(
      future: _bytes,
      builder: (context, snapshot) {
        final bytes = snapshot.data;
        final Widget child;
        if (bytes != null) {
          child = Image.memory(
            bytes,
            fit: widget.fit,
            semanticLabel: widget.fileName,
            gaplessPlayback: true,
          );
        } else if (snapshot.hasError) {
          child = Container(
            height: 64,
            alignment: Alignment.center,
            padding: const EdgeInsets.all(8),
            child: Text(
              AppLocalizations.of(context).imageLoadFailed,
              style: TextStyle(color: colors.mutedForeground, fontSize: 12),
              textAlign: TextAlign.center,
            ),
          );
        } else {
          child = SizedBox(
            height: widget.maxHeight.clamp(0, 120),
            child: const Center(
              child: SizedBox(
                width: 18,
                height: 18,
                child: CircularProgressIndicator(strokeWidth: 2),
              ),
            ),
          );
        }
        return ConstrainedBox(
          constraints: BoxConstraints(maxHeight: widget.maxHeight),
          child: DecoratedBox(
            decoration: BoxDecoration(
              border: Border.all(color: colors.border),
              borderRadius: BorderRadius.circular(OrcaSizes.radius),
              color: colors.muted,
            ),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(OrcaSizes.radius - 1),
              child: Material(
                type: MaterialType.transparency,
                child: InkWell(
                  onTap: widget.onTap ?? (bytes == null ? null : _openFull),
                  child: child,
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
