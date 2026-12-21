import 'package:orca_mobile/src/core/errors.dart';

/// The parts of the health score (`KnowledgeHealthComponentName`); unknown parts of a newer server are left out.
enum KnowledgeHealthPart {
  review,
  freshness,
  consistency,
  currency,
  completeness,
  coverage,
}

/// One part of the score with its weight.
class KnowledgeHealthComponent {
  const KnowledgeHealthComponent({
    required this.part,
    required this.weight,
    required this.value,
  });

  final KnowledgeHealthPart part;
  final int weight;

  /// 0 to 1; `null` = does not apply.
  final double? value;
}

/// The score of one day.
class KnowledgeHealthPoint {
  const KnowledgeHealthPoint({required this.day, required this.score});

  final DateTime day;
  final int? score;
}

/// Response of `GET .../knowledge/health` (`KnowledgeHealth`).
class KnowledgeHealth {
  const KnowledgeHealth({
    required this.score,
    required this.counts,
    required this.components,
    required this.history,
  });

  factory KnowledgeHealth.fromJson(Object? json) => switch (json) {
    {
      'counts': Map<String, Object?> counts,
      'components': List<Object?> components,
      'history': List<Object?> history,
    } =>
      KnowledgeHealth(
        score: switch (json['score']) {
          final int score => score,
          _ => null,
        },
        counts: {
          for (final MapEntry(:key, :value) in counts.entries)
            if (value is int) key: value,
        },
        components: [
          for (final component in components)
            if (component case {'name': String name, 'weight': int weight})
              if (KnowledgeHealthPart.values.asNameMap()[name] case final part?)
                KnowledgeHealthComponent(
                  part: part,
                  weight: weight,
                  value: switch (component['value']) {
                    final num value => value.toDouble(),
                    _ => null,
                  },
                ),
        ],
        history: [
          for (final point in history)
            if (point case {'day': String day})
              if (DateTime.tryParse(day) case final date?)
                KnowledgeHealthPoint(
                  day: date,
                  score: switch (point['score']) {
                    final int score => score,
                    _ => null,
                  },
                ),
        ],
      ),
    _ => throw ApiFormatException.shape('KnowledgeHealth'),
  };

  /// 0 to 100; `null` without entries.
  final int? score;

  /// `KnowledgeHealthCounts` by name (`approved`, `proposed`, `gaps` …).
  final Map<String, int> counts;
  final List<KnowledgeHealthComponent> components;

  /// One value per day, oldest first.
  final List<KnowledgeHealthPoint> history;
}
