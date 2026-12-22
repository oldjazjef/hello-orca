import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:share_plus/share_plus.dart';

/// Loads the bytes of an image (with the session cookie, therefore not through `Image.network`).
typedef ImageLoader = Future<Uint8List> Function(String imageId);

/// Loads an image from Files scaled down to a width in pixels (`null` = the original).
typedef SizedImageLoader = Future<Uint8List> Function(
  String fileId,
  int? width,
);

/// One image that can be shown in the full-screen gallery.
@immutable
class GalleryImage {
  const GalleryImage({
    required this.id,
    required this.name,
    required this.loader,
    this.mimeType,
  });

  /// Image ID for [loader] (attachment or file in Files).
  final String id;
  final String name;
  final ImageLoader loader;
  final String? mimeType;
}

/// The images of a chat or list that can be browsed together in the full-screen view (in display order).
/// A [ChatImage](chat_image.dart) below it opens the gallery at its own image.
class ImageGallery extends InheritedWidget {
  const ImageGallery({required this.images, required super.child, super.key});

  final List<GalleryImage> images;

  static List<GalleryImage>? maybeOf(BuildContext context) =>
      context.getInheritedWidgetOfExactType<ImageGallery>()?.images;

  @override
  bool updateShouldNotify(ImageGallery oldWidget) =>
      !identical(images, oldWidget.images);
}

/// All images of [messages] (oldest first) in the order the chat shows them: attachments, then image files.
List<GalleryImage> chatGalleryImages(
  Iterable<ChatMessage> messages, {
  required ImageLoader? images,
  required ImageLoader? files,
}) => [
  for (final message in messages) ...[
    if (images != null)
      for (final image in message.attachments)
        GalleryImage(
          id: image.id,
          name: image.fileName,
          loader: images,
          mimeType: image.mimeType.wire,
        ),
    if (files != null)
      for (final file in message.files)
        if (file.isPreviewImage)
          GalleryImage(
            id: file.fileId!,
            name: file.fileName,
            loader: files,
            mimeType: file.mimeType,
          ),
  ],
];

/// Next index when stepping by [delta]; stays at the first or last image instead of wrapping around.
int stepIndex(int index, int delta, int length) =>
    length <= 0 ? 0 : (index + delta).clamp(0, length - 1);

/// Opens [images] full screen at [index].
Future<void> openImageGallery(
  BuildContext context,
  List<GalleryImage> images,
  int index,
) => Navigator.of(context).push(
  MaterialPageRoute<void>(
    fullscreenDialog: true,
    builder: (_) => ImageGalleryScreen(images: images, initialIndex: index),
  ),
);

/// Full-screen view: swipe or the arrows (also ← → on a keyboard) browse, pinch zooms.
class ImageGalleryScreen extends StatefulWidget {
  const ImageGalleryScreen({
    required this.images,
    this.initialIndex = 0,
    super.key,
  });

  final List<GalleryImage> images;
  final int initialIndex;

  @override
  State<ImageGalleryScreen> createState() => _ImageGalleryScreenState();
}

class _ImageGalleryScreenState extends State<ImageGalleryScreen> {
  late int _index = stepIndex(widget.initialIndex, 0, widget.images.length);
  late final PageController _pages = PageController(initialPage: _index);

  /// While an image is zoomed in, a horizontal drag pans the image instead of turning the page.
  bool _zoomed = false;

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  void _step(int delta) {
    final next = stepIndex(_index, delta, widget.images.length);
    if (next != _index) {
      unawaited(
        _pages.animateToPage(
          next,
          duration: const Duration(milliseconds: 220),
          curve: Curves.easeOut,
        ),
      );
    }
  }

  Future<void> _share(GalleryImage image) async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final data = await image.loader(image.id);
      await SharePlus.instance.share(
        ShareParams(
          files: [
            XFile.fromData(data, mimeType: image.mimeType, name: image.name),
          ],
          fileNameOverrides: [image.name],
        ),
      );
    } on Object {
      messenger.showSnackBar(SnackBar(content: Text(l10n.filesShareFailed)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final images = widget.images;
    final current = images[_index];
    final many = images.length > 1;
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.arrowLeft): () => _step(-1),
        const SingleActivator(LogicalKeyboardKey.arrowRight): () => _step(1),
      },
      child: Focus(
        autofocus: true,
        child: Scaffold(
          backgroundColor: Colors.black,
          appBar: AppBar(
            backgroundColor: Colors.black,
            foregroundColor: Colors.white,
            shape: const Border(),
            title: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  current.name,
                  style: const TextStyle(color: Colors.white, fontSize: 16),
                  overflow: TextOverflow.ellipsis,
                ),
                if (many)
                  Text(
                    l10n.galleryCounter(_index + 1, images.length),
                    key: const ValueKey('gallery-counter'),
                    style: const TextStyle(color: Colors.white70, fontSize: 12),
                  ),
              ],
            ),
            actions: [
              IconButton(
                tooltip: l10n.filesShare,
                icon: const Icon(Icons.ios_share),
                onPressed: () => unawaited(_share(current)),
              ),
            ],
          ),
          body: Stack(
            children: [
              PageView.builder(
                controller: _pages,
                physics: _zoomed
                    ? const NeverScrollableScrollPhysics()
                    : const PageScrollPhysics(),
                itemCount: images.length,
                onPageChanged: (index) => setState(() {
                  _index = index;
                  _zoomed = false;
                }),
                itemBuilder: (context, index) => _GalleryPage(
                  key: ValueKey(images[index].id),
                  image: images[index],
                  onZoomChanged: (zoomed) {
                    if (zoomed != _zoomed) {
                      setState(() => _zoomed = zoomed);
                    }
                  },
                ),
              ),
              if (many) ...[
                _NavButton(
                  alignment: Alignment.centerLeft,
                  icon: Icons.chevron_left,
                  tooltip: l10n.galleryPrevious,
                  onPressed: _index > 0 ? () => _step(-1) : null,
                ),
                _NavButton(
                  alignment: Alignment.centerRight,
                  icon: Icons.chevron_right,
                  tooltip: l10n.galleryNext,
                  onPressed: _index < images.length - 1 ? () => _step(1) : null,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _NavButton extends StatelessWidget {
  const _NavButton({
    required this.alignment,
    required this.icon,
    required this.tooltip,
    required this.onPressed,
  });

  final Alignment alignment;
  final IconData icon;
  final String tooltip;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => Align(
    alignment: alignment,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6),
      child: AnimatedOpacity(
        opacity: onPressed == null ? 0.25 : 1,
        duration: const Duration(milliseconds: 150),
        child: IconButton(
          tooltip: tooltip,
          onPressed: onPressed,
          iconSize: 30,
          style: IconButton.styleFrom(
            backgroundColor: const Color(0x33FFFFFF),
            foregroundColor: Colors.white,
            disabledForegroundColor: Colors.white,
            disabledBackgroundColor: const Color(0x22FFFFFF),
          ),
          icon: Icon(icon),
        ),
      ),
    ),
  );
}

class _GalleryPage extends StatefulWidget {
  const _GalleryPage({
    required this.image,
    required this.onZoomChanged,
    super.key,
  });

  final GalleryImage image;
  final ValueChanged<bool> onZoomChanged;

  @override
  State<_GalleryPage> createState() => _GalleryPageState();
}

class _GalleryPageState extends State<_GalleryPage> {
  late final Future<Uint8List> _bytes = widget.image.loader(widget.image.id);
  final TransformationController _transform = TransformationController();

  @override
  void dispose() {
    _transform.dispose();
    super.dispose();
  }

  void _onInteractionEnd(ScaleEndDetails _) {
    widget.onZoomChanged(_transform.value.getMaxScaleOnAxis() > 1.01);
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Uint8List>(
    future: _bytes,
    builder: (context, snapshot) {
      final bytes = snapshot.data;
      if (bytes != null) {
        return InteractiveViewer(
          transformationController: _transform,
          maxScale: 6,
          onInteractionEnd: _onInteractionEnd,
          child: Center(
            child: Image.memory(
              bytes,
              semanticLabel: widget.image.name,
              gaplessPlayback: true,
            ),
          ),
        );
      }
      if (snapshot.hasError) {
        return Center(
          child: Text(
            AppLocalizations.of(context).imageLoadFailed,
            style: const TextStyle(color: Colors.white70),
          ),
        );
      }
      return const Center(child: CircularProgressIndicator());
    },
  );
}
