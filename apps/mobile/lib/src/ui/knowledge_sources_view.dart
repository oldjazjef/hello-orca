import 'dart:async';

import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge_connectors.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/knowledge_source_screen.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Date and time of an event, e.g. "7.12.2026 16:42".
String knowledgeWhen(DateTime time, String locale) =>
    '${dateLabel(time, locale)} ${timeLabel(time, locale)}';

/// A number with the digit grouping of [locale].
String knowledgeNumber(int value, String locale) =>
    NumberFormat.decimalPattern(locale).format(value);

/// Icon of a connector; unknown (external) connectors get a generic one.
IconData connectorIcon(String connectorId) => switch (connectorId) {
  'confluence' => Icons.article_outlined,
  'jira' => Icons.task_alt,
  'website' => Icons.language,
  'obsidian' => Icons.hub_outlined,
  'mcp' => Icons.extension_outlined,
  'sharepoint' => Icons.folder_shared_outlined,
  'notion' => Icons.sticky_note_2_outlined,
  'google-drive' => Icons.add_to_drive,
  _ => Icons.cable,
};

/// Label, tone and whether to show a spinner for the state of a source.
({String label, Tone tone, bool busy}) sourceStatusOf(
  AppLocalizations l10n,
  ConnectorSource source,
) {
  final run = source.lastSync;
  if (!source.enabled) {
    return (label: l10n.sourcePaused, tone: Tone.neutral, busy: false);
  }
  if (run == null) {
    return (label: l10n.sourceStatusNever, tone: Tone.neutral, busy: false);
  }
  return switch (run.status) {
    SyncRunStatus.queued => (
      label: l10n.sourceStatusQueued,
      tone: Tone.warning,
      busy: true,
    ),
    SyncRunStatus.running => (
      label: l10n.sourceStatusRunning,
      tone: Tone.info,
      busy: true,
    ),
    SyncRunStatus.succeeded => (
      label: l10n.sourceStatusSucceeded,
      tone: Tone.success,
      busy: false,
    ),
    SyncRunStatus.failed => (
      label: l10n.sourceStatusFailed,
      tone: Tone.danger,
      busy: false,
    ),
    SyncRunStatus.cancelled => (
      label: l10n.sourceStatusCancelled,
      tone: Tone.neutral,
      busy: false,
    ),
  };
}

/// Pill with the state of a source.
class SourceStatusPill extends StatelessWidget {
  const SourceStatusPill({required this.source, super.key});

  final ConnectorSource source;

  @override
  Widget build(BuildContext context) {
    final status = sourceStatusOf(AppLocalizations.of(context), source);
    return Pill(
      key: Key('source-status-${source.id}'),
      label: status.label,
      tone: status.tone,
      leading: status.busy
          ? const SizedBox.square(
              dimension: 10,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : null,
    );
  }
}

/// Text for the schedule of a source.
String sourceScheduleLabel(
  AppLocalizations l10n,
  KnowledgeSchedule? schedule,
) => switch (schedule) {
  null => l10n.sourceScheduleNone,
  KnowledgeCronSchedule(:final expression) => l10n.sourceScheduleCron(
    expression,
  ),
  KnowledgeIntervalSchedule(:final minutes) when minutes % 1440 == 0 =>
    l10n.sourceScheduleDays(minutes ~/ 1440),
  KnowledgeIntervalSchedule(:final minutes) when minutes % 60 == 0 =>
    l10n.sourceScheduleHours(minutes ~/ 60),
  KnowledgeIntervalSchedule(:final minutes) => l10n.sourceScheduleMinutes(
    minutes,
  ),
};

/// Starts a sync and says so; `true` if the server accepted it. Owners and admins only; the server checks it too.
Future<bool> syncKnowledgeSource(
  BuildContext context,
  KnowledgeRepository repository,
  ConnectorSource source,
) async {
  final l10n = AppLocalizations.of(context);
  final messenger = ScaffoldMessenger.of(context);
  void say(String text) => messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
  try {
    await repository.syncSource(source.id);
    say(l10n.sourceSyncStarted);
    return true;
  } on Object catch (error) {
    say(
      error is ApiHttpException && error.statusCode == 403
          ? l10n.knowledgeForbidden
          : error is OrcaException
          ? localizedErrorText(l10n, error)
          : l10n.sourceSyncFailed,
    );
    return false;
  }
}

/// The "Sources" segment of the knowledge tab: the knowledge maintenance and the sources of the project with their
/// state. Creating and editing sources stays in the web app.
class KnowledgeSourcesView extends StatefulWidget {
  const KnowledgeSourcesView({
    required this.repository,
    required this.readOnly,
    required this.canAdmin,
    required this.revision,
    required this.changes,
    this.onFlaggedChanged,
    super.key,
  });

  final KnowledgeRepository repository;

  /// Remote work is off: the app only reads.
  final bool readOnly;
  final bool canAdmin;

  /// Changes when the server announced `knowledgeSourcesChanged`: the list reloads.
  final int revision;

  /// Fires when a source or its runs changed; screens opened from here listen to it.
  final Listenable changes;

  /// The maintenance flagged or cleared entries (the list of entries reloads).
  final VoidCallback? onFlaggedChanged;

  @override
  State<KnowledgeSourcesView> createState() => _KnowledgeSourcesViewState();
}

class _KnowledgeSourcesViewState extends State<KnowledgeSourcesView> {
  List<ConnectorSource>? _sources;
  Object? _error;
  int _generation = 0;
  final Set<String> _syncing = <String>{};

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(KnowledgeSourcesView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.revision != widget.revision) {
      unawaited(_load(keepList: true));
    }
  }

  bool get _mayChange => widget.canAdmin && !widget.readOnly;

  Future<void> _load({bool keepList = false}) async {
    final generation = ++_generation;
    if (!keepList) {
      setState(() {
        _sources = null;
        _error = null;
      });
    }
    try {
      final sources = await widget.repository.sources();
      if (mounted && generation == _generation) {
        setState(() {
          _sources = sources;
          _error = null;
        });
      }
    } on OrcaException catch (error) {
      if (mounted && generation == _generation && _sources == null) {
        setState(() => _error = error);
      }
    }
  }

  Future<void> _sync(ConnectorSource source) async {
    if (_syncing.contains(source.id)) {
      return;
    }
    setState(() => _syncing.add(source.id));
    final started = await syncKnowledgeSource(
      context,
      widget.repository,
      source,
    );
    if (!mounted) {
      return;
    }
    setState(() => _syncing.remove(source.id));
    if (started) {
      await _load(keepList: true);
    }
  }

  Future<void> _open(ConnectorSource source) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => KnowledgeSourceScreen(
          repository: widget.repository,
          source: source,
          readOnly: widget.readOnly,
          canAdmin: widget.canAdmin,
          changes: widget.changes,
        ),
      ),
    );
    if (mounted) {
      await _load(keepList: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final sources = _sources;
    final error = _error;
    if (sources == null) {
      return error == null
          ? const Center(child: CircularProgressIndicator())
          : ErrorRetry(
              message: error is OrcaException
                  ? localizedErrorText(l10n, error)
                  : l10n.sourcesLoadFailed,
              onRetry: () => unawaited(_load()),
            );
    }
    return RefreshIndicator(
      onRefresh: () => _load(keepList: true),
      child: ListView(
        key: const Key('knowledge-sources-list'),
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
        children: [
          KnowledgeMaintenanceCard(
            repository: widget.repository,
            canChange: _mayChange,
            onFlaggedChanged: widget.onFlaggedChanged,
          ),
          const SizedBox(height: 8),
          if (sources.isEmpty)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(
                l10n.sourcesEmpty,
                textAlign: TextAlign.center,
                style: TextStyle(color: colors.mutedForeground),
              ),
            )
          else
            for (final source in sources)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: KnowledgeSourceCard(
                  source: source,
                  busy: _syncing.contains(source.id),
                  onSync: _mayChange ? () => unawaited(_sync(source)) : null,
                  onTap: () => unawaited(_open(source)),
                ),
              ),
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 4, 4, 0),
            child: Text(
              l10n.sourceWebOnly,
              style: TextStyle(fontSize: 12, color: colors.mutedForeground),
            ),
          ),
        ],
      ),
    );
  }
}

/// Small line with an icon, used for the facts of a source.
class SourceFact extends StatelessWidget {
  const SourceFact(this.icon, this.text, {super.key});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final color = OrcaColors.of(context).mutedForeground;
    return Row(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 1),
          child: Icon(icon, size: 14, color: color),
        ),
        const SizedBox(width: 5),
        Flexible(
          child: Text(text, style: TextStyle(fontSize: 12, color: color)),
        ),
      ],
    );
  }
}

/// A bar that shows how much of a daily limit a source has used.
class SourceBudget extends StatelessWidget {
  const SourceBudget({
    required this.label,
    required this.used,
    required this.max,
    super.key,
  });

  final String label;
  final int used;
  final int max;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final share = max <= 0 ? 0.0 : (used / max).clamp(0.0, 1.0);
    final full = max > 0 && used >= max;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: TextStyle(
            fontSize: 12,
            color: full ? colors.danger.foreground : colors.mutedForeground,
          ),
        ),
        const SizedBox(height: 3),
        ClipRRect(
          borderRadius: BorderRadius.circular(3),
          child: LinearProgressIndicator(
            value: share,
            minHeight: 5,
            color: full ? colors.danger.foreground : colors.primary,
            backgroundColor: colors.border,
          ),
        ),
      ],
    );
  }
}

/// The counters of a source against its limits: documents, documents waiting, and today's extraction budget.
class SourceCounters extends StatelessWidget {
  const SourceCounters({required this.source, super.key});

  final ConnectorSource source;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final locale = l10n.localeName;
    final counters = source.counters;
    final limits = source.limits;
    return Column(
      key: Key('source-counters-${source.id}'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 12,
          runSpacing: 4,
          children: [
            SourceFact(
              Icons.description_outlined,
              l10n.sourceDocumentCount(counters.documents),
            ),
            if (counters.pendingExtraction > 0)
              SourceFact(
                Icons.hourglass_empty,
                l10n.sourcePendingCount(counters.pendingExtraction),
              ),
          ],
        ),
        const SizedBox(height: 8),
        if (limits.maxExtractionJobsPerDay == 0)
          Text(
            l10n.sourceBudgetOff,
            style: TextStyle(fontSize: 12, color: colors.mutedForeground),
          )
        else ...[
          SourceBudget(
            label: l10n.sourceBudgetJobs(
              counters.extractionJobsToday,
              limits.maxExtractionJobsPerDay,
            ),
            used: counters.extractionJobsToday,
            max: limits.maxExtractionJobsPerDay,
          ),
          const SizedBox(height: 8),
          SourceBudget(
            label: l10n.sourceBudgetChars(
              knowledgeNumber(counters.charsToday, locale),
              knowledgeNumber(limits.maxCharsPerDay, locale),
            ),
            used: counters.charsToday,
            max: limits.maxCharsPerDay,
          ),
        ],
      ],
    );
  }
}

/// A source in the list: name, connector, state, last sync, counters against limits and "Sync now".
class KnowledgeSourceCard extends StatelessWidget {
  const KnowledgeSourceCard({
    required this.source,
    required this.onTap,
    required this.busy,
    this.onSync,
    super.key,
  });

  final ConnectorSource source;
  final VoidCallback onTap;

  /// `null` for people who may not sync (members, remote work off).
  final VoidCallback? onSync;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final run = source.lastSync;
    final error = run?.status == SyncRunStatus.failed ? run?.error : null;
    return OrcaCard(
      key: Key('knowledge-source-${source.id}'),
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                  color: colors.tone(Tone.info).background,
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(
                  connectorIcon(source.connectorId),
                  size: 20,
                  color: colors.tone(Tone.info).foreground,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      source.name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: textTheme.titleSmall,
                    ),
                    Text(
                      source.connectorName,
                      style: TextStyle(
                        fontSize: 12,
                        color: colors.mutedForeground,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              SourceStatusPill(source: source),
            ],
          ),
          const SizedBox(height: 10),
          if (run != null)
            SourceFact(
              Icons.sync,
              l10n.sourceLastSync(knowledgeWhen(run.at, l10n.localeName)),
            ),
          if (error != null) ...[
            const SizedBox(height: 4),
            Text(
              error,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, color: colors.danger.foreground),
            ),
          ],
          const SizedBox(height: 10),
          SourceCounters(source: source),
          if (onSync != null) ...[
            const SizedBox(height: 10),
            Align(
              alignment: Alignment.centerLeft,
              child: FilledButton.tonalIcon(
                key: Key('source-sync-${source.id}'),
                onPressed: busy || source.syncing || !source.enabled
                    ? null
                    : onSync,
                icon: const Icon(Icons.sync, size: 18),
                label: Text(l10n.sourceSyncNow),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Knowledge maintenance: on or off, how often, "Check now" and the last check. Owners and admins change it.
class KnowledgeMaintenanceCard extends StatefulWidget {
  const KnowledgeMaintenanceCard({
    required this.repository,
    required this.canChange,
    this.onFlaggedChanged,
    super.key,
  });

  final KnowledgeRepository repository;

  /// Owner or admin, and remote work is on.
  final bool canChange;
  final VoidCallback? onFlaggedChanged;

  @override
  State<KnowledgeMaintenanceCard> createState() =>
      _KnowledgeMaintenanceCardState();
}

class _KnowledgeMaintenanceCardState extends State<KnowledgeMaintenanceCard> {
  KnowledgeMaintenance? _maintenance;
  bool _failed = false;
  bool _busy = false;

  /// Intervals the card offers; the current one is added if it is not among them.
  static const List<int> _intervals = [1, 3, 7, 14, 30, 90];

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final maintenance = await widget.repository.maintenance();
      if (mounted) {
        setState(() {
          _maintenance = maintenance;
          _failed = false;
        });
      }
    } on OrcaException {
      if (mounted) {
        setState(() => _failed = true);
      }
    }
  }

  Future<void> _update({bool? enabled, int? intervalDays}) async {
    if (_busy) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      final maintenance = await widget.repository.updateMaintenance(
        enabled: enabled,
        intervalDays: intervalDays,
      );
      if (mounted) {
        setState(() => _maintenance = maintenance);
      }
    } on Object catch (error) {
      if (mounted) {
        showKnowledgeSnack(context, _errorText(l10n, error));
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _run() async {
    if (_busy) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      final result = await widget.repository.runMaintenance();
      if (mounted) {
        showKnowledgeSnack(
          context,
          result.jobNumber == null
              ? l10n.maintenanceNothing
              : l10n.maintenanceStarted(result.jobNumber!),
        );
      }
      await _load();
      widget.onFlaggedChanged?.call();
    } on Object catch (error) {
      if (mounted) {
        showKnowledgeSnack(context, _errorText(l10n, error));
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  String _errorText(AppLocalizations l10n, Object error) =>
      error is ApiHttpException && error.statusCode == 403
      ? l10n.knowledgeForbidden
      : error is OrcaException
      ? localizedErrorText(l10n, error)
      : l10n.maintenanceFailed;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final maintenance = _maintenance;
    final small = TextStyle(fontSize: 12, color: colors.mutedForeground);
    final Widget body;
    if (maintenance == null) {
      body = _failed
          ? Row(
              children: [
                Expanded(child: Text(l10n.maintenanceLoadFailed, style: small)),
                TextButton(
                  onPressed: () => unawaited(_load()),
                  child: Text(l10n.retry),
                ),
              ],
            )
          : const Padding(
              padding: EdgeInsets.symmetric(vertical: 8),
              child: Center(child: CircularProgressIndicator()),
            );
    } else {
      final intervals = {..._intervals, maintenance.intervalDays}.toList()
        ..sort();
      final lastRun = maintenance.lastRunAt;
      body = Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(l10n.maintenanceHelp, style: small),
          const SizedBox(height: 6),
          SwitchListTile(
            key: const Key('maintenance-enabled'),
            contentPadding: EdgeInsets.zero,
            dense: true,
            title: Text(l10n.maintenanceEnabled),
            value: maintenance.enabled,
            onChanged: widget.canChange && !_busy
                ? (value) => unawaited(_update(enabled: value))
                : null,
          ),
          SizedBox(
            height: 40,
            child: ListView(
              key: const Key('maintenance-intervals'),
              scrollDirection: Axis.horizontal,
              children: [
                for (final days in intervals)
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: ChoiceChip(
                      key: Key('maintenance-interval-$days'),
                      label: Text(l10n.maintenanceInterval(days)),
                      selected: maintenance.intervalDays == days,
                      onSelected: widget.canChange && !_busy
                          ? (_) => unawaited(_update(intervalDays: days))
                          : null,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 12,
            runSpacing: 4,
            children: [
              SourceFact(
                Icons.history,
                lastRun == null
                    ? l10n.maintenanceNeverRun
                    : l10n.maintenanceLastRun(
                        knowledgeWhen(lastRun, l10n.localeName),
                      ),
              ),
              if (maintenance.flaggedCount > 0)
                SourceFact(
                  Icons.flag_outlined,
                  l10n.maintenanceFlagged(maintenance.flaggedCount),
                ),
            ],
          ),
          if (widget.canChange) ...[
            const SizedBox(height: 10),
            Align(
              alignment: Alignment.centerLeft,
              child: FilledButton.tonalIcon(
                key: const Key('maintenance-run'),
                onPressed: _busy ? null : () => unawaited(_run()),
                icon: const Icon(Icons.fact_check_outlined, size: 18),
                label: Text(l10n.maintenanceRunNow),
              ),
            ),
          ] else ...[
            const SizedBox(height: 6),
            Text(l10n.maintenanceOwnersOnly, style: small),
          ],
        ],
      );
    }
    return OrcaCard(
      key: const Key('knowledge-maintenance'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.auto_fix_high, size: 18, color: colors.primary),
              const SizedBox(width: 8),
              Expanded(
                child: Text(l10n.maintenanceTitle, style: textTheme.titleSmall),
              ),
            ],
          ),
          const SizedBox(height: 6),
          body,
        ],
      ),
    );
  }
}

/// A short message at the bottom of the screen.
void showKnowledgeSnack(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
}
