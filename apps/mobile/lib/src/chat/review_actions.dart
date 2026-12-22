import 'package:orca_mobile/src/api/models/review.dart';

/// The verdict being drafted for one image; [approved] is `null` until decided.
class DraftVerdict {
  bool? approved;
  String comment = '';
  List<ReviewMark> marks = const <ReviewMark>[];
}

/// What a human has entered on a review card so far. It lives outside the card, so scrolling the card out of view does
/// not lose it, and the card in the main chat and the one in the thread share it.
class ReviewDraft {
  ReviewDraft(int images)
    : verdicts = List.generate(images, (_) => DraftVerdict(), growable: false);

  final List<DraftVerdict> verdicts;
  String comment = '';

  /// Images already copied into the reference (by file ID).
  final Set<String> addedToReference = <String>{};

  int get undecided =>
      verdicts.where((verdict) => verdict.approved == null).length;

  /// Approving drops the marks, they only explain a rejection.
  void decide(int index, {required bool approved}) {
    final verdict = verdicts[index]..approved = approved;
    if (approved) {
      verdict.marks = const <ReviewMark>[];
    }
  }

  void approveAll() {
    for (var index = 0; index < verdicts.length; index++) {
      decide(index, approved: true);
    }
  }

  /// The verdicts to send, or `null` while an image is undecided. Comments and marks belong to rejected images only.
  List<ReviewVerdict>? finished() {
    final result = <ReviewVerdict>[];
    for (final verdict in verdicts) {
      switch (verdict.approved) {
        case null:
          return null;
        case true:
          result.add(const ReviewVerdict(approved: true));
        case false:
          result.add(
            ReviewVerdict(
              approved: false,
              comment: verdict.comment.trim(),
              marks: verdict.marks,
            ),
          );
      }
    }
    return result;
  }
}

/// Reviews the images an agent submitted via their card (main chat or thread).
abstract interface class ReviewActions {
  /// The draft of a question's review with [images] images; the same object on every call.
  ReviewDraft reviewDraft(String questionId, int images);

  Future<void> answerReview(
    String questionId, {
    required List<ReviewVerdict> verdicts,
    String comment,
  });

  /// Copies an image from Files into the reference [slug].
  Future<void> addReferenceImage(String slug, String fileId);
}
