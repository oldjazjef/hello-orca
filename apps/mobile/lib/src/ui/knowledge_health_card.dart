import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge_health.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

String _partLabel(AppLocalizations l10n, KnowledgeHealthPart part) =>
    switch (part) {
      KnowledgeHealthPart.review => l10n.knowledgeHealthReview,
      KnowledgeHealthPart.freshness => l10n.knowledgeHealthFreshness,
      KnowledgeHealthPart.consistency => l10n.knowledgeHealthConsistency,
      KnowledgeHealthPart.currency => l10n.knowledgeHealthCurrency,
      KnowledgeHealthPart.completeness => l10n.knowledgeHealthCompleteness,
      KnowledgeHealthPart.coverage => l10n.knowledgeHealthCoverage,
    };

/// The health score with its parts as bars and its history as a sparkline.
class KnowledgeHealthCard extends StatelessWidget {
  const KnowledgeHealthCard({
    required this.health,
    required this.onRetry,
    super.key,
  });

  final Future<KnowledgeHealth> health;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final small = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    return FutureBuilder<KnowledgeHealth>(
      future: health,
      builder: (context, snapshot) {
        final error = snapshot.error;
        final data = snapshot.data;
        if (error != null) {
          return OrcaCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  error is OrcaException
                      ? localizedErrorText(l10n, error)
                      : l10n.knowledgeHealthLoadFailed,
                ),
                TextButton(onPressed: onRetry, child: Text(l10n.reload)),
              ],
            ),
          );
        }
        if (data == null) {
          return const Padding(
            padding: EdgeInsets.all(16),
            child: Center(child: CircularProgressIndicator()),
          );
        }
        final score = data.score;
        final (verdict, tone) = score == null
            ? (null, Tone.info)
            : score >= 80
            ? (l10n.knowledgeHealthGood, Tone.success)
            : score >= 50
            ? (l10n.knowledgeHealthFair, Tone.warning)
            : (l10n.knowledgeHealthPoor, Tone.danger);
        final points = [for (final point in data.history) ?point.score];
        return OrcaCard(
          child: Column(
            key: const Key('knowledge-health'),
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(l10n.knowledgeHealthTitle, style: textTheme.titleSmall),
              const SizedBox(height: 6),
              if (score == null)
                Text(l10n.knowledgeHealthEmpty, style: small)
              else ...[
                Row(
                  crossAxisAlignment: CrossAxisAlignment.baseline,
                  textBaseline: TextBaseline.alphabetic,
                  children: [
                    Text(
                      '$score',
                      key: const Key('health-score'),
                      style: textTheme.displaySmall?.copyWith(
                        color: colors.tone(tone).foreground,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(l10n.knowledgeHealthOutOf, style: small),
                    const Spacer(),
                    if (verdict != null) Pill(label: verdict, tone: tone),
                  ],
                ),
                const SizedBox(height: 8),
                for (final component in data.components)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Column(
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                _partLabel(l10n, component.part),
                                style: textTheme.bodySmall,
                              ),
                            ),
                            Text(switch (component.value) {
                              final value? => '${(value * 100).round()} %',
                              null => l10n.knowledgeHealthNotApplicable,
                            }, style: small),
                          ],
                        ),
                        const SizedBox(height: 3),
                        ClipRRect(
                          borderRadius: BorderRadius.circular(3),
                          child: LinearProgressIndicator(
                            value: component.value ?? 0,
                            minHeight: 6,
                            backgroundColor: colors.muted,
                            color: colors.primary,
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
              const SizedBox(height: 14),
              Text(l10n.knowledgeHealthHistory, style: textTheme.labelMedium),
              const SizedBox(height: 6),
              if (points.length < 2)
                Text(l10n.knowledgeHealthHistoryEmpty, style: small)
              else
                Semantics(
                  label: l10n.knowledgeHealthHistoryLabel(points.last),
                  child: SizedBox(
                    key: const Key('health-history'),
                    height: 44,
                    width: double.infinity,
                    child: CustomPaint(
                      painter: _Sparkline(points, colors.primary),
                    ),
                  ),
                ),
            ],
          ),
        );
      },
    );
  }
}

/// The scores as a line, scaled to the range they cover (at least 20 points, so that small changes stay small).
class _Sparkline extends CustomPainter {
  const _Sparkline(this.points, this.color);

  final List<int> points;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    var low = points.first;
    var high = points.first;
    for (final point in points) {
      low = point < low ? point : low;
      high = point > high ? point : high;
    }
    final span = (high - low) < 20 ? 20 : high - low;
    final base = (low + high - span) / 2;
    Offset at(int index) => Offset(
      3 + (size.width - 6) * index / (points.length - 1),
      size.height - 3 - (size.height - 6) * (points[index] - base) / span,
    );
    final path = Path()..moveTo(at(0).dx, at(0).dy);
    for (var index = 1; index < points.length; index++) {
      path.lineTo(at(index).dx, at(index).dy);
    }
    canvas.drawPath(
      path,
      Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..strokeJoin = StrokeJoin.round,
    );
    canvas.drawCircle(at(points.length - 1), 3, Paint()..color = color);
  }

  @override
  bool shouldRepaint(_Sparkline oldDelegate) =>
      oldDelegate.points != points || oldDelegate.color != color;
}
