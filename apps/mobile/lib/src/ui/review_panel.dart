import 'dart:async';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/api/models/review.dart';
import 'package:orca_mobile/src/chat/review_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/chat_image.dart' show ChatImage;
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Narrowest column for a result; more space shows more results side by side.
const double _minResultWidth = 220;
const double _gap = 12;

/// Width in pixels of the image versions the card loads.
const int _referenceWidth = 256;
const int _resultWidth = 640;

/// Image review inside a question card like in the web app: the reference's images, then the results; per image "Fits"
/// or "Reject" with a comment and marks. Every image opens full screen on tap. After the review, approved images can be
/// added to the reference.
class ReviewPanel extends StatefulWidget {
  const ReviewPanel({
    required this.question,
    required this.review,
    this.actions,
    this.loader,
    this.previewLoader,
    super.key,
  });

  final ChatQuestion question;
  final ImageReview review;

  /// Sends the review; without it the panel only shows the images and verdicts.
  final ReviewActions? actions;

  /// Loads images from Files; without it only their names appear.
  final ImageLoader? loader;

  /// Loads the smaller versions the card shows; without it [loader] is used.
  final SizedImageLoader? previewLoader;

  @override
  State<ReviewPanel> createState() => _ReviewPanelState();
}

class _ReviewPanelState extends State<ReviewPanel> {
  late final ReviewDraft _draft = _loadDraft();
  bool _busy = false;
  String? _error;

  ReviewDraft _loadDraft() {
    final id = widget.question.id;
    final images = widget.review.images.length;
    return id == null
        ? ReviewDraft(images)
        : widget.actions?.reviewDraft(id, images) ?? ReviewDraft(images);
  }

  ImageLoader? _preview(int width) {
    final load = widget.previewLoader;
    return load == null ? null : (id) => load(id, width);
  }

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _error = localizedErrorText(l10n, exception));
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _send() async {
    final id = widget.question.id;
    final actions = widget.actions;
    final verdicts = _draft.finished();
    if (id == null || actions == null || verdicts == null) {
      return;
    }
    await _run(
      () => actions.answerReview(
        id,
        verdicts: verdicts,
        comment: _draft.comment.trim(),
      ),
    );
  }

  Future<void> _addToReference(String slug, ProjectFile image) async {
    final actions = widget.actions;
    if (actions == null) {
      return;
    }
    await _run(() async {
      await actions.addReferenceImage(slug, image.id);
      _draft.addedToReference.add(image.id);
    });
  }

  Future<void> _mark(int index) async {
    final loader = widget.loader;
    if (loader == null) {
      return;
    }
    final verdict = _draft.verdicts[index];
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        fullscreenDialog: true,
        builder: (_) => ReviewMarkScreen(
          title: AppLocalizations.of(context).reviewImageLabel(index + 1),
          image: widget.review.images[index],
          loader: loader,
          marks: verdict.marks,
          onChanged: (marks) {
            verdict.marks = marks;
            if (mounted) {
              setState(() {});
            }
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final question = widget.question;
    final review = widget.review;
    final reference = review.reference;
    final loader = widget.loader;
    final open = question.canAnswer && widget.actions != null;
    final undecided = _draft.undecided;
    final answerText = question.answerText ?? '';
    final caption = textTheme.labelMedium?.copyWith(
      color: colors.mutedForeground,
      fontWeight: FontWeight.w600,
    );

    final content = Column(
      key: const Key('review-panel'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          reference == null
              ? l10n.reviewNoReference
              : l10n.reviewReference(reference.name),
          style: caption,
        ),
        if (reference != null && reference.images.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final image in reference.images)
                  if (loader != null)
                    SizedBox.square(
                      dimension: 64,
                      child: ChatImage(
                        key: Key('review-reference-${image.id}'),
                        imageId: image.id,
                        fileName: image.name,
                        loader: loader,
                        previewLoader: _preview(_referenceWidth),
                        maxHeight: 64,
                      ),
                    )
                  else
                    Text(image.name, style: textTheme.bodySmall),
              ],
            ),
          ),
        const SizedBox(height: 12),
        Text(l10n.reviewResults, style: caption),
        const SizedBox(height: 6),
        LayoutBuilder(
          builder: (context, constraints) {
            final columns =
                ((constraints.maxWidth + _gap) / (_minResultWidth + _gap))
                    .floor()
                    .clamp(1, 4);
            final width =
                (constraints.maxWidth - _gap * (columns - 1)) / columns;
            return Wrap(
              spacing: _gap,
              runSpacing: 16,
              children: [
                for (var index = 0; index < review.images.length; index++)
                  SizedBox(
                    width: width,
                    child: _result(index, open: open),
                  ),
              ],
            );
          },
        ),
        if (open) ...[
          const SizedBox(height: 12),
          _CommentField(
            key: const Key('review-overall'),
            text: _draft.comment,
            enabled: !_busy,
            hint: l10n.reviewOverallHint,
            onChanged: (text) => _draft.comment = text,
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              OutlinedButton(
                key: const Key('review-approve-all'),
                onPressed: _busy ? null : () => setState(_draft.approveAll),
                child: Text(l10n.reviewApproveAll),
              ),
              FilledButton(
                key: const Key('review-send'),
                onPressed: _busy || undecided > 0
                    ? null
                    : () => unawaited(_send()),
                child: Text(l10n.reviewSend),
              ),
            ],
          ),
          if (undecided > 0)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(
                l10n.reviewUndecided(undecided),
                style: textTheme.bodySmall?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
            ),
        ] else if (question.status == QuestionStatus.answered &&
            answerText.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Text(
              review.verdicts == null
                  ? l10n.questionAnswerFree(
                      question.answeredBy ?? l10n.questionSomeone,
                      ': $answerText',
                    )
                  : '${l10n.reviewBy(question.answeredBy ?? l10n.questionSomeone)} $answerText',
              key: const Key('review-answer'),
              style: textTheme.bodyMedium,
            ),
          ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(_error!, style: TextStyle(color: colors.destructive)),
          ),
      ],
    );
    if (loader == null) {
      return content;
    }
    // Full screen, the reference and the results can be browsed together to compare them.
    return ImageGallery(
      images: [
        for (final image in reference?.images ?? const <ProjectFile>[])
          GalleryImage(
            id: image.id,
            name: image.name,
            loader: loader,
            mimeType: image.mimeType,
          ),
        for (final (index, image) in review.images.indexed)
          GalleryImage(
            id: image.id,
            name: '${l10n.reviewImageLabel(index + 1)} · ${image.name}',
            loader: loader,
            mimeType: image.mimeType,
          ),
      ],
      child: content,
    );
  }

  Widget _result(int index, {required bool open}) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final image = widget.review.images[index];
    final loader = widget.loader;
    final draft = _draft.verdicts[index];
    final stored = widget.review.verdicts?.elementAtOrNull(index);
    final approved = open ? draft.approved : stored?.approved;
    final marks = open ? draft.marks : stored?.marks ?? const <ReviewMark>[];
    final comment = stored?.comment ?? '';
    final reference = widget.review.reference;
    return Column(
      key: Key('review-image-$index'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (loader == null)
          Text(image.name)
        else
          Stack(
            children: [
              ChatImage(
                imageId: image.id,
                fileName: image.name,
                loader: loader,
                previewLoader: _preview(_resultWidth),
              ),
              Positioned.fill(child: ReviewMarks(marks: marks)),
            ],
          ),
        const SizedBox(height: 4),
        Text(
          l10n.reviewImageLabel(index + 1),
          style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
        const SizedBox(height: 6),
        if (open) ...[
          Row(
            children: [
              Expanded(
                child: _VerdictButton(
                  key: Key('review-approve-$index'),
                  icon: Icons.check,
                  label: l10n.reviewApprove,
                  tone: colors.success,
                  selected: draft.approved == true,
                  onPressed: _busy
                      ? null
                      : () => setState(
                          () => _draft.decide(index, approved: true),
                        ),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _VerdictButton(
                  key: Key('review-reject-$index'),
                  icon: Icons.close,
                  label: l10n.reviewReject,
                  tone: colors.danger,
                  selected: draft.approved == false,
                  onPressed: _busy
                      ? null
                      : () => setState(
                          () => _draft.decide(index, approved: false),
                        ),
                ),
              ),
            ],
          ),
          if (draft.approved == false) ...[
            const SizedBox(height: 8),
            _CommentField(
              key: Key('review-comment-$index'),
              text: draft.comment,
              enabled: !_busy,
              hint: l10n.reviewCommentHint,
              onChanged: (text) => draft.comment = text,
            ),
            if (loader != null)
              TextButton.icon(
                key: Key('review-mark-$index'),
                onPressed: _busy ? null : () => unawaited(_mark(index)),
                icon: const Icon(Icons.add_location_alt_outlined, size: 18),
                label: Text(
                  marks.isEmpty
                      ? l10n.reviewMarkSpots
                      : l10n.reviewMarkSpotsCount(marks.length),
                ),
              ),
          ],
        ] else if (approved != null) ...[
          Pill(
            label: approved ? l10n.reviewApproved : l10n.reviewRejected,
            tone: approved ? Tone.success : Tone.danger,
          ),
          if (comment.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(comment, style: textTheme.bodyMedium),
            ),
          if (approved && reference != null && widget.actions != null)
            _draft.addedToReference.contains(image.id)
                ? Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Text(
                      l10n.reviewAddedToReference(reference.name),
                      style: textTheme.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  )
                : Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: OutlinedButton(
                      key: Key('review-to-reference-$index'),
                      onPressed: _busy
                          ? null
                          : () => unawaited(
                              _addToReference(reference.slug, image),
                            ),
                      child: Text(l10n.reviewToReference),
                    ),
                  ),
        ],
      ],
    );
  }
}

class _VerdictButton extends StatelessWidget {
  const _VerdictButton({
    required this.icon,
    required this.label,
    required this.tone,
    required this.selected,
    required this.onPressed,
    super.key,
  });

  final IconData icon;
  final String label;
  final StatusColors tone;
  final bool selected;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => Semantics(
    selected: selected,
    child: OutlinedButton.icon(
      onPressed: onPressed,
      style: selected
          ? OutlinedButton.styleFrom(
              backgroundColor: tone.background,
              foregroundColor: tone.foreground,
              side: BorderSide(color: tone.foreground),
            )
          : null,
      icon: Icon(icon, size: 18),
      label: Text(label, overflow: TextOverflow.ellipsis),
    ),
  );
}

/// A text field that starts with the drafted [text] and reports every change.
class _CommentField extends StatefulWidget {
  const _CommentField({
    required this.text,
    required this.enabled,
    required this.hint,
    required this.onChanged,
    super.key,
  });

  final String text;
  final bool enabled;
  final String hint;
  final ValueChanged<String> onChanged;

  @override
  State<_CommentField> createState() => _CommentFieldState();
}

class _CommentFieldState extends State<_CommentField> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.text,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TextField(
    controller: _controller,
    enabled: widget.enabled,
    minLines: 1,
    maxLines: 5,
    maxLength: reviewCommentMaxLength,
    textCapitalization: TextCapitalization.sentences,
    onChanged: widget.onChanged,
    decoration: InputDecoration(
      isDense: true,
      hintText: widget.hint,
      counterText: '',
    ),
  );
}

/// Numbered circles at the [marks] of an image; fills the image's box and lets taps through.
class ReviewMarks extends StatelessWidget {
  const ReviewMarks({required this.marks, super.key});

  static const double _size = 24;

  final List<ReviewMark> marks;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return IgnorePointer(
      child: LayoutBuilder(
        builder: (context, constraints) => Stack(
          clipBehavior: Clip.none,
          children: [
            for (final (index, mark) in marks.indexed)
              Positioned(
                left: mark.x * constraints.maxWidth - _size / 2,
                top: mark.y * constraints.maxHeight - _size / 2,
                child: Container(
                  key: Key('review-mark-dot-$index'),
                  width: _size,
                  height: _size,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: colors.card.withValues(alpha: 0.75),
                    border: Border.all(color: colors.destructive, width: 2),
                  ),
                  child: Text(
                    '${index + 1}',
                    style: TextStyle(
                      color: colors.destructive,
                      fontSize: 12,
                      height: 1,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Full screen: a tap on the image sets a mark there, pinching zooms. Changes are reported at once via [onChanged].
class ReviewMarkScreen extends StatefulWidget {
  const ReviewMarkScreen({
    required this.title,
    required this.image,
    required this.loader,
    required this.marks,
    required this.onChanged,
    super.key,
  });

  final String title;
  final ProjectFile image;
  final ImageLoader loader;
  final List<ReviewMark> marks;
  final ValueChanged<List<ReviewMark>> onChanged;

  @override
  State<ReviewMarkScreen> createState() => _ReviewMarkScreenState();
}

class _ReviewMarkScreenState extends State<ReviewMarkScreen> {
  late final Future<Uint8List> _bytes = widget.loader(widget.image.id);
  late List<ReviewMark> _marks = widget.marks;
  final GlobalKey _imageKey = GlobalKey();

  void _change(List<ReviewMark> marks) {
    setState(() => _marks = marks);
    widget.onChanged(marks);
  }

  void _add(TapUpDetails details) {
    final size = _imageKey.currentContext?.size;
    if (size == null || _marks.length >= reviewMarksMax) {
      return;
    }
    final position = details.localPosition;
    _change([
      ..._marks,
      ReviewMark.at(position.dx, position.dy, size.width, size.height),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        shape: const Border(),
        title: Text(widget.title, style: const TextStyle(color: Colors.white)),
        actions: [
          IconButton(
            key: const Key('review-mark-undo'),
            tooltip: l10n.reviewMarkUndo,
            icon: const Icon(Icons.undo),
            color: Colors.white,
            disabledColor: Colors.white30,
            onPressed: _marks.isEmpty
                ? null
                : () => _change(_marks.sublist(0, _marks.length - 1)),
          ),
          TextButton(
            key: const Key('review-mark-done'),
            style: TextButton.styleFrom(foregroundColor: Colors.white),
            onPressed: () => Navigator.of(context).pop(),
            child: Text(l10n.reviewMarkDone),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
            child: Text(
              l10n.reviewMarkHint,
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white70),
            ),
          ),
          Expanded(
            child: FutureBuilder<Uint8List>(
              future: _bytes,
              builder: (context, snapshot) {
                final bytes = snapshot.data;
                if (bytes != null) {
                  return InteractiveViewer(
                    maxScale: 6,
                    child: Center(
                      child: GestureDetector(
                        onTapUp: _add,
                        child: Stack(
                          key: _imageKey,
                          clipBehavior: Clip.none,
                          children: [
                            Image.memory(
                              bytes,
                              key: const Key('review-mark-image'),
                              semanticLabel: widget.image.name,
                              gaplessPlayback: true,
                            ),
                            Positioned.fill(child: ReviewMarks(marks: _marks)),
                          ],
                        ),
                      ),
                    ),
                  );
                }
                if (snapshot.hasError) {
                  return Center(
                    child: Text(
                      l10n.imageLoadFailed,
                      style: const TextStyle(color: Colors.white70),
                    ),
                  );
                }
                return const Center(child: CircularProgressIndicator());
              },
            ),
          ),
        ],
      ),
    );
  }
}
