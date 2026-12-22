import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/chat/review_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/image_gallery.dart';
import 'package:orca_mobile/src/ui/review_panel.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Label for the state of a question.
String questionStatusLabel(AppLocalizations l10n, QuestionStatus status) =>
    switch (status) {
      QuestionStatus.pending => l10n.questionStatusPending,
      QuestionStatus.answered => l10n.questionStatusAnswered,
      QuestionStatus.closed => l10n.questionStatusClosed,
    };

/// Label for the state of an image review.
String reviewStatusLabel(AppLocalizations l10n, QuestionStatus status) =>
    switch (status) {
      QuestionStatus.pending => l10n.reviewStatusPending,
      QuestionStatus.answered => l10n.reviewStatusAnswered,
      QuestionStatus.closed => l10n.reviewStatusClosed,
    };

/// Answer card of an agent's question like in the web app: 2 to 4 options with one sentence on what happens then, one
/// recommended, plus a free answer. Images to review appear as a [ReviewPanel] instead. The answer applies in the main chat and in the thread.
class QuestionCard extends StatefulWidget {
  const QuestionCard({
    required this.question,
    this.actions,
    this.reviewActions,
    this.fileLoader,
    this.filePreviewLoader,
    this.onOpenThread,
    this.threadLabel,
    super.key,
  });

  final ChatQuestion question;

  /// Answers the question; without it the card only shows the state.
  final QuestionActions? actions;

  /// Sends the verdicts of an image review; without it the review is read-only.
  final ReviewActions? reviewActions;

  /// Loads the images of a review from Files (full size and smaller).
  final ImageLoader? fileLoader;
  final SizedImageLoader? filePreviewLoader;

  /// Opens the thread (on the copy in the main chat).
  final VoidCallback? onOpenThread;
  final String? threadLabel;

  @override
  State<QuestionCard> createState() => _QuestionCardState();
}

class _QuestionCardState extends State<QuestionCard> {
  final TextEditingController _text = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _answer({int? choice, String text = ''}) async {
    final id = widget.question.id;
    final actions = widget.actions;
    if (id == null || actions == null || _busy) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await actions.answerQuestion(id, choice: choice, text: text);
      _text.clear();
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _error = exception.message);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final question = widget.question;
    final review = question.review;
    final open = question.canAnswer && widget.actions != null;
    final tone = switch (question.status) {
      QuestionStatus.pending => Tone.warning,
      QuestionStatus.answered => Tone.success,
      QuestionStatus.closed => Tone.neutral,
    };
    final chosen =
        question.choice == null || question.choice! >= question.options.length
        ? null
        : question.options[question.choice!].label;
    return OrcaCard(
      key: const Key('question-card'),
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Pill(
                label: review == null
                    ? questionStatusLabel(l10n, question.status)
                    : reviewStatusLabel(l10n, question.status),
                tone: tone,
              ),
              const Spacer(),
              if (widget.onOpenThread != null)
                GestureDetector(
                  onTap: widget.onOpenThread,
                  child: Text(
                    '${widget.threadLabel ?? l10n.questionOpenThread} ›',
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.primary,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
            ],
          ),
          if (review != null)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: ReviewPanel(
                key: ValueKey('review-${question.id}'),
                question: question,
                review: review,
                actions: widget.reviewActions,
                loader: widget.fileLoader,
                previewLoader: widget.filePreviewLoader,
              ),
            )
          else ...[
            for (var index = 0; index < question.options.length; index++)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: _OptionTile(
                  key: Key('question-option-$index'),
                  number: index + 1,
                  option: question.options[index],
                  recommended: question.recommended == index,
                  chosen: question.choice == index,
                  onTap: open && !_busy
                      ? () => _answer(choice: index, text: _text.text.trim())
                      : null,
                ),
              ),
            if (open) ...[
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('question-text'),
                      controller: _text,
                      enabled: !_busy,
                      minLines: 1,
                      maxLines: 4,
                      textCapitalization: TextCapitalization.sentences,
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: question.options.isEmpty
                            ? l10n.questionAnswerHint
                            : l10n.questionOwnAnswerHint,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    key: const Key('question-send'),
                    onPressed: _busy
                        ? null
                        : () {
                            final text = _text.text.trim();
                            if (text.isNotEmpty) {
                              _answer(text: text);
                            }
                          },
                    child: Text(l10n.questionSend),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                question.mirror
                    ? l10n.questionAlsoInThread
                    : l10n.questionAlsoInMain,
                style: textTheme.bodySmall?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
            ] else if (question.status == QuestionStatus.answered) ...[
              const SizedBox(height: 8),
              Text(
                _answerSummary(l10n, question, chosen),
                key: const Key('question-answer'),
                style: textTheme.bodyMedium,
              ),
            ],
            if (_error != null) ...[
              const SizedBox(height: 6),
              Text(_error!, style: TextStyle(color: colors.destructive)),
            ],
          ],
        ],
      ),
    );
  }
}

/// Sentence on who answered a question and with what.
String _answerSummary(
  AppLocalizations l10n,
  ChatQuestion question,
  String? chosen,
) {
  final name = question.answeredBy ?? l10n.questionSomeone;
  final suffix = question.answerText == null ? '.' : ': ${question.answerText}';
  return chosen == null
      ? l10n.questionAnswerFree(name, suffix)
      : l10n.questionAnswerChosen(name, chosen, suffix);
}

class _OptionTile extends StatelessWidget {
  const _OptionTile({
    required this.number,
    required this.option,
    required this.recommended,
    required this.chosen,
    required this.onTap,
    super.key,
  });

  final int number;
  final QuestionOption option;
  final bool recommended;
  final bool chosen;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Material(
      color: chosen ? colors.info.background : colors.background,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(
          color: chosen || recommended ? colors.primary : colors.border,
          width: chosen ? 1.5 : 1,
        ),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 22,
                height: 22,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: colors.muted,
                  shape: BoxShape.circle,
                ),
                child: Text(
                  '$number',
                  style: textTheme.bodySmall?.copyWith(
                    fontWeight: FontWeight.w700,
                    color: colors.mutedForeground,
                  ),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(option.label, style: textTheme.titleSmall),
                        if (recommended)
                          Pill(
                            label: l10n.questionRecommended,
                            tone: Tone.info,
                          ),
                        if (chosen)
                          Pill(label: l10n.questionChosen, tone: Tone.success),
                      ],
                    ),
                    if (option.description.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Text(
                          option.description,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
