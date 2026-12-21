import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/knowledge_document_screen.dart';
import 'package:orca_mobile/src/ui/knowledge_sources_view.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// One source: state, counters against limits, "Sync now", the history of its runs and its documents (searchable).
/// Reloads when [changes] fires (the server announced `knowledgeSourcesChanged`).
class KnowledgeSourceScreen extends StatefulWidget {
  const KnowledgeSourceScreen({
    required this.repository,
    required this.source,
    required this.readOnly,
    required this.canAdmin,
    required this.changes,
    super.key,
  });

  final KnowledgeRepository repository;

  /// The source as the list had it; shown at once while the runs load.
  final ConnectorSource source;
  final bool readOnly;
  final bool canAdmin;
  final Listenable changes;

  @override
  State<KnowledgeSourceScreen> createState() => _KnowledgeSourceScreenState();
}

class _KnowledgeSourceScreenState extends State<KnowledgeSourceScreen> {
  late ConnectorSource _source = widget.source;
  List<KnowledgeSyncRun>? _runs;
  bool _runsFailed = false;
  bool _syncing = false;

  /// Counts up when the source changed; the documents section reloads with it.
  int _revision = 0;

  @override
  void initState() {
    super.initState();
    widget.changes.addListener(_onChanged);
    unawaited(_loadRuns());
  }

  @override
  void dispose() {
    widget.changes.removeListener(_onChanged);
    super.dispose();
  }

  void _onChanged() {
    unawaited(_reload());
  }

  Future<void> _reload() async {
    try {
      final sources = await widget.repository.sources();
      final fresh = sources.where((source) => source.id == _source.id);
      if (mounted && fresh.isNotEmpty) {
        setState(() {
          _source = fresh.first;
          _revision++;
        });
      }
    } on OrcaException {
      // The shown state stays; the next event or a pull to refresh tries again.
    }
    await _loadRuns();
  }

  Future<void> _loadRuns() async {
    try {
      final runs = await widget.repository.sourceRuns(_source.id);
      if (mounted) {
        setState(() {
          _runs = runs;
          _runsFailed = false;
        });
      }
    } on OrcaException {
      if (mounted && _runs == null) {
        setState(() => _runsFailed = true);
      }
    }
  }

  bool get _mayChange => widget.canAdmin && !widget.readOnly;

  Future<void> _sync() async {
    if (_syncing) {
      return;
    }
    setState(() => _syncing = true);
    final started = await syncKnowledgeSource(
      context,
      widget.repository,
      _source,
    );
    if (!mounted) {
      return;
    }
    setState(() => _syncing = false);
    if (started) {
      await _reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final source = _source;
    final locale = l10n.localeName;
    final small = TextStyle(fontSize: 12, color: colors.mutedForeground);
    final runs = _runs;
    return Scaffold(
      appBar: AppBar(title: Text(source.name, maxLines: 1)),
      body: RefreshIndicator(
        onRefresh: _reload,
        child: ListView(
          key: const Key('knowledge-source-screen'),
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
          children: [
            Row(
              children: [
                Icon(
                  connectorIcon(source.connectorId),
                  size: 20,
                  color: colors.primary,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    source.connectorName,
                    style: textTheme.titleMedium,
                  ),
                ),
                SourceStatusPill(source: source),
              ],
            ),
            const SizedBox(height: 10),
            Wrap(
              spacing: 12,
              runSpacing: 4,
              children: [
                SourceFact(
                  Icons.schedule,
                  sourceScheduleLabel(l10n, source.schedule),
                ),
                if (source.nextSyncAt case final next?)
                  SourceFact(
                    Icons.event,
                    l10n.sourceNextSync(knowledgeWhen(next, locale)),
                  ),
                if (source.hostName case final host?)
                  SourceFact(Icons.dns_outlined, l10n.sourceHost(host)),
                if (source.webhookEnabled)
                  SourceFact(Icons.webhook, l10n.sourceWebhook),
                SourceFact(
                  Icons.rule,
                  l10n.sourceLimitDocuments(source.limits.maxDocumentsPerSync),
                ),
              ],
            ),
            const SizedBox(height: 14),
            SourceCounters(source: source),
            if (_mayChange) ...[
              const SizedBox(height: 12),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  key: const Key('source-detail-sync'),
                  onPressed: _syncing || source.syncing || !source.enabled
                      ? null
                      : () => unawaited(_sync()),
                  icon: const Icon(Icons.sync),
                  label: Text(l10n.sourceSyncNow),
                ),
              ),
            ] else if (widget.readOnly) ...[
              const SizedBox(height: 8),
              Text(l10n.knowledgeReadOnly, style: small),
            ],
            _SectionTitle(l10n.sourceRuns),
            if (runs == null)
              _runsFailed
                  ? Row(
                      children: [
                        Expanded(
                          child: Text(l10n.sourceRunsLoadFailed, style: small),
                        ),
                        TextButton(
                          onPressed: () => unawaited(_loadRuns()),
                          child: Text(l10n.retry),
                        ),
                      ],
                    )
                  : const Padding(
                      padding: EdgeInsets.all(12),
                      child: Center(child: CircularProgressIndicator()),
                    )
            else if (runs.isEmpty)
              Text(l10n.sourceNoRuns, style: small)
            else
              Column(
                key: const Key('source-runs'),
                children: [
                  for (var index = 0; index < runs.length; index++)
                    SyncRunTile(
                      run: runs[index],
                      last: index == runs.length - 1,
                    ),
                ],
              ),
            const SizedBox(height: 8),
            KnowledgeDocumentsSection(
              repository: widget.repository,
              source: source,
              readOnly: widget.readOnly,
              revision: _revision,
            ),
          ],
        ),
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.title);

  final String title;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 24, bottom: 8),
    child: Text(title, style: Theme.of(context).textTheme.titleMedium),
  );
}

String _triggerLabel(AppLocalizations l10n, SyncTrigger trigger) =>
    switch (trigger) {
      SyncTrigger.manual => l10n.runTriggerManual,
      SyncTrigger.schedule => l10n.runTriggerSchedule,
      SyncTrigger.webhook => l10n.runTriggerWebhook,
      SyncTrigger.test => l10n.runTriggerTest,
    };

String _runStatusLabel(AppLocalizations l10n, SyncRunStatus status) =>
    switch (status) {
      SyncRunStatus.queued => l10n.sourceStatusQueued,
      SyncRunStatus.running => l10n.sourceStatusRunning,
      SyncRunStatus.succeeded => l10n.sourceStatusSucceeded,
      SyncRunStatus.failed => l10n.sourceStatusFailed,
      SyncRunStatus.cancelled => l10n.sourceStatusCancelled,
    };

/// One run of the history: when, what started it, result, counts and, if there is one, the error.
class SyncRunTile extends StatelessWidget {
  const SyncRunTile({required this.run, required this.last, super.key});

  final KnowledgeSyncRun run;
  final bool last;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final tone = switch (run.status) {
      SyncRunStatus.succeeded => Tone.success,
      SyncRunStatus.failed => Tone.danger,
      SyncRunStatus.queued => Tone.warning,
      SyncRunStatus.running => Tone.info,
      SyncRunStatus.cancelled => Tone.neutral,
    };
    final toneColors = colors.tone(tone);
    final small = TextStyle(fontSize: 12, color: colors.mutedForeground);
    final icon = switch (run.status) {
      SyncRunStatus.succeeded => Icons.check_circle,
      SyncRunStatus.failed => Icons.error,
      SyncRunStatus.queued => Icons.schedule,
      SyncRunStatus.running => Icons.sync,
      SyncRunStatus.cancelled => Icons.cancel,
    };
    return IntrinsicHeight(
      key: Key('sync-run-${run.id}'),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            width: 28,
            child: Column(
              children: [
                Icon(icon, size: 18, color: toneColors.foreground),
                if (!last)
                  Expanded(
                    child: Container(
                      width: 2,
                      margin: const EdgeInsets.symmetric(vertical: 2),
                      color: colors.border,
                    ),
                  ),
              ],
            ),
          ),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(bottom: last ? 0 : 14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${_runStatusLabel(l10n, run.status)} · ${_triggerLabel(l10n, run.trigger)}',
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  Text(
                    run.hostName == null
                        ? knowledgeWhen(run.at, l10n.localeName)
                        : '${knowledgeWhen(run.at, l10n.localeName)} · ${l10n.runHost(run.hostName!)}',
                    style: small,
                  ),
                  if (run.status == SyncRunStatus.succeeded ||
                      run.seen > 0) ...[
                    const SizedBox(height: 2),
                    Text(
                      l10n.runCounts(
                        run.created,
                        run.changed,
                        run.unchanged,
                        run.removed,
                      ),
                      style: small,
                    ),
                  ],
                  if (run.truncated)
                    Text(
                      l10n.runTruncated,
                      style: TextStyle(
                        fontSize: 12,
                        color: colors.tone(Tone.warning).foreground,
                      ),
                    ),
                  if (run.extractionJobNumber case final number?)
                    Text(l10n.runExtraction(number), style: small)
                  else if (run.extractionSkipped case final reason?)
                    Text(l10n.runExtractionSkipped(reason), style: small),
                  if (run.error case final error?)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(
                        error,
                        style: TextStyle(
                          fontSize: 12,
                          color: colors.danger.foreground,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
