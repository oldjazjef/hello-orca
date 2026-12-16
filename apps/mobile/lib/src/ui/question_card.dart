import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/chat.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Deutsche Bezeichnung des Zustands einer Frage.
String questionStatusLabel(QuestionStatus status) => switch (status) {
  QuestionStatus.pending => 'Wartet auf Antwort',
  QuestionStatus.answered => 'Beantwortet',
  QuestionStatus.closed => 'Ohne Antwort beendet',
};

/// Antwortkarte einer Frage eines Agents wie in der Webapp: 2 bis 4 Optionen mit einem Satz, was dann geschieht, eine
/// empfohlen, dazu eine freie Antwort. Die Antwort gilt im Hauptchat und im Thread.
class QuestionCard extends StatefulWidget {
  const QuestionCard({
    required this.question,
    this.actions,
    this.onOpenThread,
    this.threadLabel,
    super.key,
  });

  final ChatQuestion question;

  /// Beantwortet die Frage; ohne ihn zeigt die Karte nur den Stand.
  final QuestionActions? actions;

  /// Öffnet den Thread (an der Kopie im Hauptchat).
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
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final question = widget.question;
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
              Pill(label: questionStatusLabel(question.status), tone: tone),
              const Spacer(),
              if (widget.onOpenThread != null)
                GestureDetector(
                  onTap: widget.onOpenThread,
                  child: Text(
                    '${widget.threadLabel ?? 'Thread öffnen'} ›',
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.primary,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
            ],
          ),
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
                          ? 'Antwort …'
                          : 'Oder eigene Antwort …',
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
                  child: const Text('Antworten'),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              question.mirror
                  ? 'Gilt auch im Thread des Auftrags.'
                  : 'Gilt auch im Hauptchat.',
              style: textTheme.bodySmall?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
          ] else if (question.status == QuestionStatus.answered) ...[
            const SizedBox(height: 8),
            Text(
              '${question.answeredBy ?? 'Jemand'} '
              '${chosen == null ? 'hat geantwortet' : 'hat «$chosen» gewählt'}'
              '${question.answerText == null ? '.' : ': ${question.answerText}'}',
              key: const Key('question-answer'),
              style: textTheme.bodyMedium,
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: 6),
            Text(_error!, style: TextStyle(color: colors.destructive)),
          ],
        ],
      ),
    );
  }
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
                          const Pill(label: 'Empfohlen', tone: Tone.info),
                        if (chosen)
                          const Pill(label: 'Gewählt', tone: Tone.success),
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
