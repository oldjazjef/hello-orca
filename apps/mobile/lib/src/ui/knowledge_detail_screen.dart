import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/rich_body.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// One knowledge entry: text (Markdown), sources, relations as a tappable list (the entry and its direct neighbours)
/// and the history. A proposed entry can be approved or rejected here. Pops with `true` if the entry was reviewed.
class KnowledgeDetailScreen extends StatefulWidget {
  const KnowledgeDetailScreen({
    required this.repository,
    required this.entry,
    required this.canReview,
    required this.readOnly,
    super.key,
  });

  final KnowledgeRepository repository;

  /// The entry as the list had it; shown at once while the details load.
  final KnowledgeEntry entry;
  final bool canReview;
  final bool readOnly;

  @override
  State<KnowledgeDetailScreen> createState() => _KnowledgeDetailScreenState();
}

class _KnowledgeDetailScreenState extends State<KnowledgeDetailScreen> {
  late Future<KnowledgeEntryDetail> _detail = widget.repository.detail(
    widget.entry.id,
  );
  bool _changed = false;
  bool _busy = false;

  void _reload() =>
      setState(() => _detail = widget.repository.detail(widget.entry.id));

  Future<void> _approve() async {
    setState(() => _busy = true);
    final done = await approveKnowledgeEntries(context, widget.repository, [
      widget.entry.id,
    ]);
    _finish(done);
  }

  Future<void> _reject(KnowledgeEntry entry) async {
    setState(() => _busy = true);
    final done = await rejectKnowledgeEntry(context, widget.repository, entry);
    _finish(done);
  }

  void _finish(bool done) {
    if (!mounted) {
      return;
    }
    setState(() => _busy = false);
    if (done) {
      _changed = true;
      Navigator.of(context).pop(true);
    }
  }

  Future<void> _openNeighbour(KnowledgeEdgeEnd end) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => KnowledgeDetailScreen(
          repository: widget.repository,
          entry: _stub(end),
          canReview: widget.canReview,
          readOnly: widget.readOnly,
        ),
      ),
    );
    if ((changed ?? false) && mounted) {
      _changed = true;
      _reload();
    }
  }

  /// What the list of relations knows about the neighbour, until its details arrive.
  KnowledgeEntry _stub(KnowledgeEdgeEnd end) => KnowledgeEntry(
    id: end.entryId,
    scope: widget.entry.scope,
    projectId: widget.entry.projectId,
    kind: end.entryKind,
    status: end.entryStatus,
    title: end.title,
    body: '',
    tags: const [],
    confidence: null,
    createdBy: widget.entry.createdBy,
    createdAt: widget.entry.createdAt,
    updatedAt: widget.entry.updatedAt,
    sourceCount: 0,
  );

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PopScope<bool>(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) {
          Navigator.of(context).pop(_changed);
        }
      },
      child: Scaffold(
        appBar: AppBar(title: Text(l10n.knowledgeEntry)),
        body: FutureBuilder<KnowledgeEntryDetail>(
          future: _detail,
          builder: (context, snapshot) {
            final error = snapshot.error;
            if (error != null) {
              return ErrorRetry(
                message: error is OrcaException
                    ? localizedErrorText(l10n, error)
                    : l10n.knowledgeLoadFailed,
                onRetry: _reload,
              );
            }
            final detail = snapshot.data;
            if (detail == null) {
              return const Center(child: CircularProgressIndicator());
            }
            return _DetailBody(
              detail: detail,
              onOpen: (end) => unawaited(_openNeighbour(end)),
              actions: widget.canReview && detail.entry.uncertain
                  ? _ReviewBar(
                      busy: _busy,
                      onApprove: () => unawaited(_approve()),
                      onReject: () => unawaited(_reject(detail.entry)),
                    )
                  : null,
              readOnly: widget.readOnly && detail.entry.uncertain,
            );
          },
        ),
      ),
    );
  }
}

class _ReviewBar extends StatelessWidget {
  const _ReviewBar({
    required this.busy,
    required this.onApprove,
    required this.onReject,
  });

  final bool busy;
  final VoidCallback onApprove;
  final VoidCallback onReject;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Row(
      children: [
        Expanded(
          child: FilledButton.icon(
            key: const Key('knowledge-detail-approve'),
            onPressed: busy ? null : onApprove,
            icon: const Icon(Icons.check),
            label: Text(l10n.knowledgeApprove),
          ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: OutlinedButton.icon(
            key: const Key('knowledge-detail-reject'),
            onPressed: busy ? null : onReject,
            icon: const Icon(Icons.close),
            label: Text(l10n.knowledgeReject),
          ),
        ),
      ],
    );
  }
}

class _DetailBody extends StatelessWidget {
  const _DetailBody({
    required this.detail,
    required this.onOpen,
    required this.actions,
    required this.readOnly,
  });

  final KnowledgeEntryDetail detail;
  final ValueChanged<KnowledgeEdgeEnd> onOpen;
  final Widget? actions;
  final bool readOnly;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final entry = detail.entry;
    final locale = l10n.localeName;
    final small = textTheme.bodySmall?.copyWith(color: colors.mutedForeground);
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
      children: [
        KnowledgeBadges(entry: entry),
        const SizedBox(height: 10),
        Text(entry.title, style: textTheme.titleLarge),
        const SizedBox(height: 6),
        Wrap(
          spacing: 12,
          children: [
            Text(l10n.knowledgeCreatedBy(entry.createdBy.name), style: small),
            Text(dateLabel(entry.updatedAt, locale), style: small),
            if (entry.confidence case final confidence?)
              Text(
                l10n.knowledgeConfidence((confidence * 100).round()),
                style: small,
              ),
          ],
        ),
        if (entry.uncertain) ...[
          const SizedBox(height: 12),
          if (actions != null)
            actions!
          else if (readOnly)
            Text(l10n.knowledgeReadOnly, style: small),
        ],
        const SizedBox(height: 16),
        if (entry.body.trim().isNotEmpty)
          RichBody(
            entry.body,
            style: textTheme.bodyLarge?.copyWith(height: 1.4),
          ),
        if (entry.tags.isNotEmpty) ...[
          const SizedBox(height: 12),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [for (final tag in entry.tags) Pill(label: '#$tag')],
          ),
        ],
        _Section(title: l10n.knowledgeSources),
        if (detail.sources.isEmpty)
          Text(l10n.knowledgeNoSources, style: small)
        else
          for (final source in detail.sources) _SourceTile(source: source),
        _Section(title: l10n.knowledgeRelations),
        if (detail.edgesOut.isEmpty && detail.edgesIn.isEmpty)
          Text(l10n.knowledgeNoRelations, style: small)
        else ...[
          _RelationGraph(detail: detail, onOpen: onOpen),
        ],
        _Section(title: l10n.knowledgeHistory),
        if (detail.history.isEmpty)
          Text(l10n.knowledgeNoHistory, style: small)
        else
          for (final item in detail.history)
            _HistoryTile(item: item, locale: locale),
      ],
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title});

  final String title;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 24, bottom: 8),
    child: Text(title, style: Theme.of(context).textTheme.titleMedium),
  );
}

class _SourceTile extends StatelessWidget {
  const _SourceTile({required this.source});

  final KnowledgeSource source;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: OrcaCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              knowledgeSourceLabel(l10n, source.kind),
              style: Theme.of(context).textTheme.titleSmall,
            ),
            const SizedBox(height: 2),
            Text(
              source.url ?? source.ref,
              style: TextStyle(color: colors.mutedForeground, fontSize: 12),
            ),
            if (source.excerpt case final excerpt?) ...[
              const SizedBox(height: 6),
              Text(
                excerpt,
                maxLines: 4,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontStyle: FontStyle.italic),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// The entry and its direct neighbours: relations that start at the entry above, those that end at it below.
class _RelationGraph extends StatelessWidget {
  const _RelationGraph({required this.detail, required this.onOpen});

  final KnowledgeEntryDetail detail;
  final ValueChanged<KnowledgeEdgeEnd> onOpen;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final small = TextStyle(color: colors.mutedForeground, fontSize: 12);
    return Column(
      key: const Key('knowledge-relations'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (detail.edgesIn.isNotEmpty) ...[
          Text(l10n.knowledgeRelationsTo, style: small),
          const SizedBox(height: 4),
          for (final end in detail.edgesIn)
            _Neighbour(end: end, incoming: true, onTap: () => onOpen(end)),
        ],
        Container(
          margin: const EdgeInsets.symmetric(vertical: 6),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: colors.tone(Tone.info).background,
            borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
          ),
          child: Row(
            children: [
              Icon(
                Icons.circle,
                size: 10,
                color: colors.tone(Tone.info).foreground,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  detail.entry.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ),
        if (detail.edgesOut.isNotEmpty) ...[
          Text(l10n.knowledgeRelationsFrom, style: small),
          const SizedBox(height: 4),
          for (final end in detail.edgesOut)
            _Neighbour(end: end, incoming: false, onTap: () => onOpen(end)),
        ],
      ],
    );
  }
}

class _Neighbour extends StatelessWidget {
  const _Neighbour({
    required this.end,
    required this.incoming,
    required this.onTap,
  });

  final KnowledgeEdgeEnd end;

  /// The relation ends at the open entry (`other —kind→ this`).
  final bool incoming;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final edge = Text(
      knowledgeEdgeLabel(l10n, end.kind),
      style: TextStyle(
        fontSize: 12,
        fontWeight: FontWeight.w600,
        color: colors.mutedForeground,
      ),
    );
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: OrcaCard(
        onTap: onTap,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        child: Row(
          key: Key('knowledge-neighbour-${end.entryId}'),
          children: [
            Icon(
              incoming ? Icons.south_east : Icons.north_east,
              size: 16,
              color: colors.mutedForeground,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  edge,
                  const SizedBox(height: 2),
                  Text(end.title, maxLines: 2, overflow: TextOverflow.ellipsis),
                  const SizedBox(height: 4),
                  Wrap(
                    spacing: 6,
                    children: [
                      Pill(
                        label: knowledgeKindLabel(l10n, end.entryKind),
                        tone: Tone.info,
                      ),
                      if (end.entryStatus != KnowledgeStatus.approved)
                        Pill(
                          label: knowledgeStatusLabel(l10n, end.entryStatus),
                          tone: knowledgeStatusTone(end.entryStatus),
                        ),
                    ],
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

class _HistoryTile extends StatelessWidget {
  const _HistoryTile({required this.item, required this.locale});

  final KnowledgeHistoryEntry item;
  final String locale;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final small = TextStyle(color: colors.mutedForeground, fontSize: 12);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 6, right: 10),
            child: Icon(Icons.circle, size: 8, color: colors.mutedForeground),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '${knowledgeActionLabel(l10n, item.action)} · ${item.actor.name}',
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                Text(
                  '${dateLabel(item.at, locale)} ${timeLabel(item.at, locale)}',
                  style: small,
                ),
                if (item.note case final note?) Text(note),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
