import 'package:orca_mobile/src/api/models/files.dart';
import 'package:orca_mobile/src/core/errors.dart';

/// Maximum number of marks on one image (`REVIEW_MARKS_MAX`).
const int reviewMarksMax = 10;

/// Maximum length of a comment on an image or on the whole review (`REVIEW_COMMENT_MAX_LENGTH`).
const int reviewCommentMaxLength = 2000;

/// A mark on an image (`ReviewMark`): position relative to the image, 0..1 from the left and from the top.
class ReviewMark {
  const ReviewMark({required this.x, required this.y});

  /// The mark at ([dx], [dy]) on an image shown [width] × [height] large; clamped to the image, three digits.
  factory ReviewMark.at(double dx, double dy, double width, double height) {
    double relative(double value, double size) => size <= 0
        ? 0
        : ((value / size).clamp(0.0, 1.0) * 1000).roundToDouble() / 1000;
    return ReviewMark(x: relative(dx, width), y: relative(dy, height));
  }

  factory ReviewMark.fromJson(Object? json) => switch (json) {
    {'x': num x, 'y': num y} => ReviewMark(x: x.toDouble(), y: y.toDouble()),
    _ => throw ApiFormatException.shape('ReviewMark'),
  };

  final double x;
  final double y;

  Map<String, Object?> toJson() => {'x': x, 'y': y};
}

/// A human's verdict on one image (`ReviewVerdict`).
class ReviewVerdict {
  const ReviewVerdict({
    required this.approved,
    this.comment = '',
    this.marks = const <ReviewMark>[],
  });

  factory ReviewVerdict.fromJson(Object? json) => switch (json) {
    {'approved': bool approved} => ReviewVerdict(
      approved: approved,
      comment: switch (json['comment']) {
        final String comment => comment,
        _ => '',
      },
      marks: switch (json['marks']) {
        final List<Object?> marks => marks.map(ReviewMark.fromJson).toList(),
        _ => const <ReviewMark>[],
      },
    ),
    _ => throw ApiFormatException.shape('ReviewVerdict'),
  };

  final bool approved;
  final String comment;
  final List<ReviewMark> marks;

  Map<String, Object?> toJson() => {
    'approved': approved,
    'comment': comment,
    'marks': [for (final mark in marks) mark.toJson()],
  };
}

/// The reference a review compares against (`ReviewReference`), as it was when the review was requested.
class ReviewReference {
  const ReviewReference({
    required this.slug,
    required this.name,
    required this.images,
  });

  factory ReviewReference.fromJson(Object? json) => switch (json) {
    {'slug': String slug, 'name': String name, 'images': List<Object?> images}
        when slug.isNotEmpty =>
      ReviewReference(
        slug: slug,
        name: name,
        images: images.map(ProjectFile.fromJson).toList(),
      ),
    _ => throw ApiFormatException.shape('ReviewReference'),
  };

  final String slug;
  final String name;
  final List<ProjectFile> images;
}

/// Images an agent submits for review (`ImageReview`, part of a question).
class ImageReview {
  const ImageReview({
    required this.reference,
    required this.images,
    required this.verdicts,
  });

  factory ImageReview.fromJson(Object? json) => switch (json) {
    {'reference': Object? reference, 'images': List<Object?> images}
        when images.isNotEmpty =>
      ImageReview(
        reference: reference == null
            ? null
            : ReviewReference.fromJson(reference),
        images: images.map(ProjectFile.fromJson).toList(),
        verdicts: switch (json['verdicts']) {
          final List<Object?> verdicts =>
            verdicts.map(ReviewVerdict.fromJson).toList(),
          _ => null,
        },
      ),
    _ => throw ApiFormatException.shape('ImageReview'),
  };

  final ReviewReference? reference;
  final List<ProjectFile> images;

  /// One verdict per image, in the same order, once reviewed; `null` while open or if answered only in words.
  final List<ReviewVerdict>? verdicts;
}
