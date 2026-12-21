import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/knowledge_graph.dart';
import 'package:orca_mobile/src/api/models/knowledge_health.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/knowledge_health_card.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Opens the entry [entryId] named by a metrics list or the coverage.
typedef OpenKnowledgeEntry = void Function({
  required String entryId,
  required KnowledgeKind kind,
  required KnowledgeStatus status,
  required String title,
});

String knowledgeGapLabel(AppLocalizations l10n, KnowledgeGapReason reason) =>
    switch (reason) {
      KnowledgeGapReason.requirementNotImplemented =>
        l10n.knowledgeGapRequirementNotImplemented,
      KnowledgeGapReason.decisionNotJustified =>
        l10n.knowledgeGapDecisionNotJustified,
      KnowledgeGapReason.decisionWithoutReason =>
        l10n.knowledgeGapDecisionWithoutReason,
      KnowledgeGapReason.conceptWithoutRuleOrFact =>
        l10n.knowledgeGapConceptWithoutRuleOrFact,
    };

/// "23 %" for a density between 0 and 1.
String densityLabel(double density) => '${(density * 100).round()} %';

/// A bar from 0 to 1.
class DensityBar extends StatelessWidget {
  const DensityBar({required this.value, this.height = 8, super.key});

  final double value;
  final double height;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return ClipRRect(
      borderRadius: BorderRadius.circular(height / 2),
      child: LinearProgressIndicator(
        value: value.clamp(0, 1),
        minHeight: height,
        backgroundColor: colors.muted,
        color: colors.primary,
      ),
    );
  }
}

/// The metrics of the knowledge graph as lists for a phone: density overall and per cluster as bars, then gaps,
/// contradictions, outdated entries and bridges between projects, each tappable to its entry.
class KnowledgeMetricsView extends StatefulWidget {
  const KnowledgeMetricsView({
    required this.repository,
    required this.onOpenEntry,
    this.revision = 0,
    super.key,
  });

  final KnowledgeRepository repository;
  final OpenKnowledgeEntry onOpenEntry;

  /// Changes when the knowledge changed: the metrics reload.
  final int revision;

  @override
  State<KnowledgeMetricsView> createState() => _KnowledgeMetricsViewState();
}

class _KnowledgeMetricsViewState extends State<KnowledgeMetricsView> {
  late Future<KnowledgeGraph> _graph = widget.repository.graph();

  /// The health score is always that of today, so the past has none.
  late Future<KnowledgeHealth>? _health = _loadHealth();

  Future<KnowledgeHealth>? _loadHealth() => widget.repository.asOf == null
      ? (widget.repository.health()..ignore())
      : null;

  @override
  void didUpdateWidget(KnowledgeMetricsView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.revision != widget.revision ||
        oldWidget.repository.asOf != widget.repository.asOf) {
      _reload();
    }
  }

  void _reload() => setState(() {
    _graph = widget.repository.graph();
    _health = _loadHealth();
  });

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return FutureBuilder<KnowledgeGraph>(
      future: _graph,
      builder: (context, snapshot) {
        final error = snapshot.error;
        if (error != null) {
          return ErrorRetry(
            message: error is OrcaException
                ? localizedErrorText(l10n, error)
                : l10n.knowledgeMetricsLoadFailed,
            onRetry: _reload,
          );
        }
        final graph = snapshot.data;
        if (graph == null) {
          return const Center(child: CircularProgressIndicator());
        }
        return RefreshIndicator(
          onRefresh: () async {
            _reload();
            await _graph.then((_) {}, onError: (_) {});
          },
          child: _MetricsList(
            graph: graph,
            onOpenEntry: widget.onOpenEntry,
            health: switch (_health) {
              final health? => KnowledgeHealthCard(
                health: health,
                onRetry: _reload,
              ),
              null => null,
            },
          ),
        );
      },
    );
  }
}

class _MetricsList extends StatelessWidget {
  const _MetricsList({
    required this.graph,
    required this.onOpenEntry,
    this.health,
  });

  final Widget? health;

  final KnowledgeGraph graph;
  final OpenKnowledgeEntry onOpenEntry;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final metrics = graph.metrics;
    if (graph.nodes.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
        children: [
          ?health,
          Padding(
            padding: const EdgeInsets.all(32),
            child: Text(
              l10n.knowledgeMetricsEmpty,
              textAlign: TextAlign.center,
              style: TextStyle(color: colors.mutedForeground),
            ),
          ),
        ],
      );
    }
    final small = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);

    void open(String id) {
      final node = graph.nodeById(id);
      if (node != null) {
        onOpenEntry(
          entryId: node.id,
          kind: node.kind,
          status: node.status,
          title: node.title,
        );
      }
    }

    String projectNames(List<String> ids) =>
        ids.map((id) => graph.projects[id] ?? '…').join(', ');

    final gaps = [
      for (final gap in metrics.gaps)
        if (graph.nodeById(gap.entryId) case final node?) (gap, node),
    ];
    final contradictions = [
      for (final item in metrics.contradictions)
        if (graph.nodeById(item.fromId) case final from?)
          if (graph.nodeById(item.toId) case final to?) (item, from, to),
    ];
    final stale = [
      for (final item in metrics.stale)
        if (graph.nodeById(item.entryId) case final node?) (item, node),
    ];
    final bridges = [
      for (final bridge in metrics.bridges)
        if (graph.nodeById(bridge.entryId) case final node?) (bridge, node),
    ];

    return ListView(
      key: const Key('knowledge-metrics'),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
      children: [
        if (health case final card?) ...[card, const SizedBox(height: 8)],
        OrcaCard(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(
                    l10n.knowledgeMetricsDensity,
                    style: textTheme.titleSmall,
                  ),
                  const Spacer(),
                  Text(
                    densityLabel(metrics.density),
                    key: const Key('metrics-density'),
                    style: textTheme.headlineSmall,
                  ),
                ],
              ),
              const SizedBox(height: 8),
              DensityBar(value: metrics.density, height: 10),
              const SizedBox(height: 8),
              Text(
                l10n.knowledgeMetricsCounts(
                  metrics.nodeCount,
                  metrics.edgeCount,
                ),
                style: small,
              ),
              const SizedBox(height: 4),
              Text(l10n.knowledgeMetricsDensityHint, style: small),
              if (graph.truncated) ...[
                const SizedBox(height: 4),
                Text(l10n.knowledgeMetricsTruncated, style: small),
              ],
            ],
          ),
        ),
        if (metrics.clusters.isNotEmpty) ...[
          _Heading(l10n.knowledgeMetricsClusters, metrics.clusters.length),
          OrcaCard(
            child: Column(
              key: const Key('metrics-clusters'),
              children: [
                for (final cluster in metrics.clusters)
                  Padding(
                    padding: EdgeInsets.only(
                      bottom: cluster == metrics.clusters.last ? 0 : 12,
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                cluster.label.isEmpty
                                    ? l10n.knowledgeMetricsClusterUnnamed
                                    : cluster.label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: textTheme.titleSmall,
                              ),
                            ),
                            const SizedBox(width: 8),
                            Text(
                              densityLabel(cluster.density),
                              style: textTheme.titleSmall,
                            ),
                          ],
                        ),
                        const SizedBox(height: 4),
                        DensityBar(value: cluster.density),
                        const SizedBox(height: 2),
                        Text(
                          l10n.knowledgeMetricsClusterSize(cluster.size),
                          style: small,
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ],
        _Heading(l10n.knowledgeMetricsGaps, gaps.length),
        if (gaps.isEmpty)
          _None(l10n.knowledgeMetricsNone)
        else
          for (final (gap, node) in gaps)
            _EntryTile(
              key: Key('metrics-gap-${node.id}'),
              kind: node.kind,
              title: node.title,
              note: knowledgeGapLabel(l10n, gap.reason),
              onTap: () => open(node.id),
            ),
        _Heading(l10n.knowledgeMetricsContradictions, contradictions.length),
        if (contradictions.isEmpty)
          _None(l10n.knowledgeMetricsNone)
        else
          for (final (item, from, to) in contradictions)
            _EntryTile(
              key: Key('metrics-contradiction-${item.edgeId}'),
              kind: from.kind,
              title: from.title,
              note: l10n.knowledgeMetricsContradicts(to.title),
              noteColor: colors.danger.foreground,
              onTap: () => open(from.id),
            ),
        _Heading(l10n.knowledgeMetricsStale, stale.length),
        if (stale.isEmpty)
          _None(l10n.knowledgeMetricsNone)
        else
          for (final (item, node) in stale)
            _EntryTile(
              key: Key('metrics-stale-${node.id}'),
              kind: node.kind,
              title: node.title,
              note: l10n.knowledgeMetricsStaleDays(item.days),
              onTap: () => open(node.id),
            ),
        _Heading(l10n.knowledgeMetricsBridges, bridges.length),
        if (bridges.isEmpty)
          _None(l10n.knowledgeMetricsNone)
        else
          for (final (bridge, node) in bridges)
            _EntryTile(
              key: Key('metrics-bridge-${node.id}'),
              kind: node.kind,
              title: node.title,
              note: switch (bridge.reason) {
                KnowledgeBridgeReason.conceptInProjects =>
                  l10n.knowledgeMetricsBridgeConcept(
                    projectNames(bridge.projectIds),
                  ),
                KnowledgeBridgeReason.similarAcrossProjects =>
                  l10n.knowledgeMetricsBridgeSimilar(
                    projectNames(bridge.projectIds),
                  ),
              },
              onTap: () => open(node.id),
            ),
      ],
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.title, this.count);

  final String title;
  final int count;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 20, 4, 8),
      child: Row(
        children: [
          Text(title, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(width: 8),
          Text(
            '$count',
            style: TextStyle(
              color: colors.mutedForeground,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}

class _None extends StatelessWidget {
  const _None(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 4),
    child: Text(
      text,
      style: TextStyle(color: OrcaColors.of(context).mutedForeground),
    ),
  );
}

class _EntryTile extends StatelessWidget {
  const _EntryTile({
    required this.kind,
    required this.title,
    required this.note,
    required this.onTap,
    this.noteColor,
    super.key,
  });

  final KnowledgeKind kind;
  final String title;
  final String note;
  final Color? noteColor;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: OrcaCard(
        onTap: onTap,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Pill(label: knowledgeKindLabel(l10n, kind), tone: Tone.info),
                  const SizedBox(height: 6),
                  Text(
                    title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: textTheme.titleSmall,
                  ),
                  const SizedBox(height: 2),
                  Text(
                    note,
                    style: textTheme.bodySmall?.copyWith(
                      color: noteColor ?? colors.mutedForeground,
                    ),
                  ),
                ],
              ),
            ),
            Icon(Icons.chevron_right, color: colors.mutedForeground),
          ],
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------- Coverage

String knowledgeCoverageLabel(
  AppLocalizations l10n,
  KnowledgeCoverageState state,
) => switch (state) {
  KnowledgeCoverageState.open => l10n.knowledgeCoverageOpen,
  KnowledgeCoverageState.implemented => l10n.knowledgeCoverageImplemented,
  KnowledgeCoverageState.tested => l10n.knowledgeCoverageTested,
};

Tone knowledgeCoverageTone(KnowledgeCoverageState state) => switch (state) {
  KnowledgeCoverageState.open => Tone.warning,
  KnowledgeCoverageState.implemented => Tone.info,
  KnowledgeCoverageState.tested => Tone.success,
};

/// The requirements the project sees, each open, implemented or tested.
class KnowledgeCoverageView extends StatefulWidget {
  const KnowledgeCoverageView({
    required this.repository,
    required this.onOpenEntry,
    this.revision = 0,
    super.key,
  });

  final KnowledgeRepository repository;
  final OpenKnowledgeEntry onOpenEntry;
  final int revision;

  @override
  State<KnowledgeCoverageView> createState() => _KnowledgeCoverageViewState();
}

class _KnowledgeCoverageViewState extends State<KnowledgeCoverageView> {
  late Future<KnowledgeCoverage> _coverage = widget.repository.coverage();

  @override
  void didUpdateWidget(KnowledgeCoverageView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.revision != widget.revision) {
      _reload();
    }
  }

  void _reload() => setState(() {
    _coverage = widget.repository.coverage();
  });

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return FutureBuilder<KnowledgeCoverage>(
      future: _coverage,
      builder: (context, snapshot) {
        final error = snapshot.error;
        if (error != null) {
          return ErrorRetry(
            message: error is OrcaException
                ? localizedErrorText(l10n, error)
                : l10n.knowledgeCoverageLoadFailed,
            onRetry: _reload,
          );
        }
        final coverage = snapshot.data;
        if (coverage == null) {
          return const Center(child: CircularProgressIndicator());
        }
        final small = textTheme.bodySmall?.copyWith(
          color: colors.mutedForeground,
        );
        return RefreshIndicator(
          onRefresh: () async {
            _reload();
            await _coverage.then((_) {}, onError: (_) {});
          },
          child: coverage.items.isEmpty
              ? ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  children: [
                    Padding(
                      padding: const EdgeInsets.all(32),
                      child: Text(
                        l10n.knowledgeCoverageEmpty,
                        textAlign: TextAlign.center,
                        style: TextStyle(color: colors.mutedForeground),
                      ),
                    ),
                  ],
                )
              : ListView(
                  key: const Key('knowledge-coverage'),
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
                  children: [
                    OrcaCard(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            l10n.knowledgeCoverageSummary(
                              coverage.count(KnowledgeCoverageState.open),
                              coverage.count(
                                KnowledgeCoverageState.implemented,
                              ),
                              coverage.count(KnowledgeCoverageState.tested),
                            ),
                            key: const Key('coverage-summary'),
                            style: textTheme.titleSmall,
                          ),
                          const SizedBox(height: 6),
                          Text(l10n.knowledgeCoverageHint, style: small),
                        ],
                      ),
                    ),
                    const SizedBox(height: 8),
                    for (final item in coverage.items)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: OrcaCard(
                          key: Key('coverage-${item.entryId}'),
                          onTap: () => widget.onOpenEntry(
                            entryId: item.entryId,
                            kind: KnowledgeKind.requirement,
                            status: item.status,
                            title: item.title,
                          ),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 10,
                          ),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Pill(
                                      label: knowledgeCoverageLabel(
                                        l10n,
                                        item.state,
                                      ),
                                      tone: knowledgeCoverageTone(item.state),
                                    ),
                                    const SizedBox(height: 6),
                                    Text(
                                      item.title,
                                      maxLines: 3,
                                      overflow: TextOverflow.ellipsis,
                                      style: textTheme.titleSmall,
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      l10n.knowledgeCoverageLinks(
                                        item.jobs,
                                        item.pullRequests,
                                        item.tests,
                                      ),
                                      style: small,
                                    ),
                                  ],
                                ),
                              ),
                              Icon(
                                Icons.chevron_right,
                                color: colors.mutedForeground,
                              ),
                            ],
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
