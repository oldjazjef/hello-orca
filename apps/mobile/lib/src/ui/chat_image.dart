import 'dart:async';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Loads the bytes of an image (with the session cookie, therefore not through `Image.network`).
typedef ImageLoader = Future<Uint8List> Function(String imageId);

/// An image in the chat (e.g. a screenshot from an agent). Tapping shows it full screen with zoom.
class ChatImage extends StatefulWidget {
  const ChatImage({
    required this.imageId,
    required this.fileName,
    required this.loader,
    this.maxHeight = 280,
    this.fit = BoxFit.contain,
    this.onTap,
    super.key,
  });

  /// Image ID for [loader] (attachment or file in Files).
  final String imageId;
  final String fileName;
  final ImageLoader loader;
  final double maxHeight;
  final BoxFit fit;

  /// Do something else instead of the full-screen view (e.g. open the thread).
  final VoidCallback? onTap;

  @override
  State<ChatImage> createState() => _ChatImageState();
}

class _ChatImageState extends State<ChatImage> {
  late Future<Uint8List> _bytes = widget.loader(widget.imageId);

  @override
  void didUpdateWidget(ChatImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.imageId != widget.imageId) {
      _bytes = widget.loader(widget.imageId);
    }
  }

  void _openFull(Uint8List bytes) {
    unawaited(
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          fullscreenDialog: true,
          builder: (_) => _FullImage(bytes: bytes, title: widget.fileName),
        ),
      ),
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
                  onTap:
                      widget.onTap ??
                      (bytes == null ? null : () => _openFull(bytes)),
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

class _FullImage extends StatelessWidget {
  const _FullImage({required this.bytes, required this.title});

  final Uint8List bytes;
  final String title;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(title, style: const TextStyle(color: Colors.white)),
        shape: const Border(),
      ),
      body: InteractiveViewer(
        maxScale: 6,
        child: Center(child: Image.memory(bytes)),
      ),
    );
  }
}
