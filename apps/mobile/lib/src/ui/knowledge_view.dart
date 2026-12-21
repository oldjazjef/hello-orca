import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/knowledge/knowledge_repository.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/knowledge_detail_screen.dart';
import 'package:orca_mobile/src/ui/knowledge_metrics_view.dart';
import 'package:orca_mobile/src/ui/knowledge_sources_view.dart';
import 'package:orca_mobile/src/ui/knowledge_starter_sheet.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Whether a person may review: owners and admins always, everybody else when the project lets members review.
/// Without known settings the actions stay visible; the server answers 403 if they are not allowed.
bool mayReview({
  required bool canAdmin,
  required KnowledgeSettings? settings,
}) =>
    canAdmin ||
    settings == null ||
    settings.reviewers == KnowledgeReviewers.members;

/// The knowledge of a project: a searchable list with kind and status filters, and the review of proposed entries.
class KnowledgeView extends StatefulWidget {
  const KnowledgeView({
    required this.repository,
    required this.readOnly,
    required this.canAdmin,
    required this.reviewCount,
    this.revision = 0,
    this.sourcesRevision = 0,
    this.onChanged,
    this.onOpenChat,
    this.asOf,
    this.onResetAsOf,
    super.key,
  });

  final KnowledgeRepository repository;

  /// A past day (`2026-03-01`) whose state is shown, read only; `null` = today.
  final String? asOf;

  /// Goes back to today.
  final VoidCallback? onResetAsOf;

  /// Remote work is off: the app only reads.
  final bool readOnly;

  /// Owner or admin of the workspace.
  final bool canAdmin;

  /// Entries waiting for a review (for the segment label).
  final int reviewCount;

  /// Changes when the server announced `knowledgeChanged`: the list reloads.
  final int revision;

  /// Changes when the server announced `knowledgeSourcesChanged`: sources, runs and documents reload.
  final int sourcesRevision;

  /// An entry was approved or rejected here (the project refreshes its review count).
  final VoidCallback? onChanged;

  /// Shows the chat (the briefing's result appears there).
  final VoidCallback? onOpenChat;

  @override
  State<KnowledgeView> createState() => _KnowledgeViewState();
}

/// The segments of the knowledge tab.
enum _Segment { all, review, metrics, coverage, sources }

class _KnowledgeViewState extends State<KnowledgeView> {
  final TextEditingController _search = TextEditingController();
  Timer? _debounce;
  _Segment _segment = _Segment.all;
  KnowledgeKind? _kind;
  KnowledgeStatus? _status;
  String _query = '';

  List<KnowledgeEntry> _entries = const [];
  int _total = 0;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  int _generation = 0;
  KnowledgeSettings? _settings;

  /// The project has no knowledge of its own yet (offers the starter); `null` while unknown.
  bool? _ownEmpty;
  bool _briefing = false;
  final Set<String> _selected = <String>{};
  bool _busy = false;

  /// The knowledge of today or of the chosen past day.
  late KnowledgeRepository _repository = _repositoryFor(widget.asOf);

  KnowledgeRepository _repositoryFor(String? day) =>
      day == null ? widget.repository : widget.repository.at(day);

  bool get _past => widget.asOf != null;

  /// Fires when the sources changed, for the screens opened from the sources segment.
  final ValueNotifier<int> _sourcesChanged = ValueNotifier<int>(0);

  @override
  void initState() {
    super.initState();
    unawaited(_load());
    unawaited(_loadSettings());
    unawaited(_checkOwnEmpty());
  }

  bool get _review => _segment == _Segment.review;

  @override
  void didUpdateWidget(KnowledgeView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.asOf != widget.asOf ||
        oldWidget.repository != widget.repository) {
      _repository = _repositoryFor(widget.asOf);
      _selected.clear();
      // Review, coverage and sources only exist for today.
      if (_past && _segment != _Segment.metrics) {
        _segment = _Segment.all;
      }
      unawaited(_load());
    }
    if (oldWidget.revision != widget.revision) {
      unawaited(_load(keepList: true));
      unawaited(_checkOwnEmpty());
    }
    if (oldWidget.sourcesRevision != widget.sourcesRevision) {
      _sourcesChanged.value++;
    }
  }

  @override
  void dispose() {
    _sourcesChanged.dispose();
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _loadSettings() async {
    try {
      final settings = await widget.repository.settings();
      if (mounted) {
        setState(() => _settings = settings);
      }
    } on OrcaException {
      // Unknown who may review: the actions stay visible and the server decides.
    }
  }

  Future<void> _checkOwnEmpty() async {
    try {
      final response = await widget.repository.list(
        scope: KnowledgeScopeFilter.own,
      );
      if (mounted) {
        setState(() => _ownEmpty = response.total == 0);
      }
    } on OrcaException {
      // Without the count the starter stays hidden.
    }
  }

  Future<void> _startBriefing() async {
    if (_briefing) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    setState(() => _briefing = true);
    try {
      final job = await widget.repository.briefing();
      if (mounted) {
        showKnowledgeMessage(
          context,
          l10n.knowledgeBriefingStarted(job.jobNumber),
        );
        widget.onOpenChat?.call();
      }
    } on OrcaException {
      if (mounted) {
        showKnowledgeMessage(context, l10n.knowledgeBriefingFailed);
      }
    } finally {
      if (mounted) {
        setState(() => _briefing = false);
      }
    }
  }

  Future<void> _startStarter() async {
    final l10n = AppLocalizations.of(context);
    final created = await showKnowledgeStarterSheet(
      context,
      repository: widget.repository,
    );
    if (created == null || !mounted) {
      return;
    }
    showKnowledgeMessage(context, l10n.knowledgeStarterDone(created));
    widget.onChanged?.call();
    unawaited(_checkOwnEmpty());
    await _load(keepList: true);
  }

  bool get _canReview =>
      !_past &&
      !widget.readOnly &&
      mayReview(canAdmin: widget.canAdmin, settings: _settings);

  KnowledgeStatus? get _effectiveStatus =>
      _review ? KnowledgeStatus.proposed : _status;

  Future<void> _load({bool keepList = false}) async {
    final generation = ++_generation;
    if (!keepList) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final response = await _repository.list(
        query: _query,
        kind: _kind,
        status: _effectiveStatus,
      );
      if (!mounted || generation != _generation) {
        return;
      }
      setState(() {
        _entries = response.entries;
        _total = response.total;
        _loading = false;
        _error = null;
        final ids = {for (final entry in response.entries) entry.id};
        _selected.removeWhere((id) => !ids.contains(id));
      });
    } on OrcaException catch (error) {
      if (mounted && generation == _generation) {
        setState(() {
          _loading = false;
          _error = error;
        });
      }
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore) {
      return;
    }
    final generation = _generation;
    setState(() => _loadingMore = true);
    try {
      final response = await _repository.list(
        query: _query,
        kind: _kind,
        status: _effectiveStatus,
        offset: _entries.length,
      );
      if (mounted && generation == _generation) {
        setState(() {
          final known = {for (final entry in _entries) entry.id};
          _entries = [
            ..._entries,
            for (final entry in response.entries)
              if (!known.contains(entry.id)) entry,
          ];
          _total = response.total;
        });
      }
    } on OrcaException catch (error) {
      if (mounted && generation == _generation) {
        showKnowledgeMessage(
          context,
          knowledgeActionError(AppLocalizations.of(context), error),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _loadingMore = false);
      }
    }
  }

  void _onSearchChanged(String text) {
    _debounce?.cancel();
    _debounce = Timer(
      const Duration(milliseconds: 350),
      () => _applyQuery(text),
    );
  }

  void _applyQuery(String text) {
    final query = text.trim();
    if (query != _query) {
      _query = query;
      unawaited(_load());
    }
  }

  void _setSegment(_Segment segment) {
    if (segment == _segment) {
      return;
    }
    final isList = segment == _Segment.all || segment == _Segment.review;
    setState(() {
      _segment = segment;
      _selected.clear();
    });
    if (isList) {
      unawaited(_load());
    }
  }

  void _openEntryById({
    required String entryId,
    required KnowledgeKind kind,
    required KnowledgeStatus status,
    required String title,
  }) => unawaited(
    openKnowledgeEntryById(
      context,
      _repository,
      entryId: entryId,
      kind: kind,
      status: status,
      title: title,
      readOnly: widget.readOnly,
    ),
  );

  void _setKind(KnowledgeKind? kind) {
    setState(() => _kind = kind);
    unawaited(_load());
  }

  void _setStatus(KnowledgeStatus? status) {
    setState(() => _status = status);
    unawaited(_load());
  }

  Future<void> _afterChange(bool changed) async {
    if (changed) {
      widget.onChanged?.call();
      await _load(keepList: true);
    }
  }

  Future<void> _approve(List<String> ids) async {
    if (_busy) {
      return;
    }
    setState(() => _busy = true);
    try {
      final done = await approveKnowledgeEntries(
        context,
        widget.repository,
        ids,
      );
      if (done) {
        _selected.removeAll(ids);
      }
      await _afterChange(done);
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _reject(KnowledgeEntry entry) async {
    if (_busy) {
      return;
    }
    final done = await rejectKnowledgeEntry(context, widget.repository, entry);
    if (mounted) {
      await _afterChange(done);
    }
  }

  Future<void> _open(KnowledgeEntry entry) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => KnowledgeDetailScreen(
          repository: _repository,
          entry: entry,
          canReview: _canReview,
          readOnly: widget.readOnly,
        ),
      ),
    );
    if (mounted) {
      await _afterChange(changed ?? false);
    }
  }

  void _toggle(String id) => setState(() {
    if (!_selected.remove(id)) {
      _selected.add(id);
    }
  });

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final canReview = _canReview;
    final segments = _SegmentRow(
      key: const Key('knowledge-segments'),
      segments: [
        (_Segment.all, l10n.knowledgeSegmentAll),
        if (!_past)
          (_Segment.review, l10n.knowledgeSegmentReview(widget.reviewCount)),
        (_Segment.metrics, l10n.knowledgeSegmentMetrics),
        if (!_past) ...[
          (_Segment.coverage, l10n.knowledgeSegmentCoverage),
          (_Segment.sources, l10n.knowledgeSegmentSources),
        ],
      ],
      selected: _segment,
      onSelected: _setSegment,
    );
    final banner = switch (widget.asOf) {
      final day? => KnowledgeAsOfBanner(day: day, onReset: widget.onResetAsOf),
      null => null,
    };
    if (_segment == _Segment.sources) {
      return Column(
        children: [
          segments,
          Expanded(
            child: KnowledgeSourcesView(
              repository: widget.repository,
              readOnly: widget.readOnly,
              canAdmin: widget.canAdmin,
              revision: widget.sourcesRevision,
              changes: _sourcesChanged,
              onFlaggedChanged: () => unawaited(_load(keepList: true)),
            ),
          ),
        ],
      );
    }
    if (_segment == _Segment.metrics) {
      return Column(
        children: [
          ?banner,
          segments,
          Expanded(
            child: KnowledgeMetricsView(
              repository: _repository,
              revision: widget.revision,
              onOpenEntry: _openEntryById,
            ),
          ),
        ],
      );
    }
    if (_segment == _Segment.coverage) {
      return Column(
        children: [
          segments,
          Expanded(
            child: KnowledgeCoverageView(
              repository: widget.repository,
              revision: widget.revision,
              onOpenEntry: _openEntryById,
            ),
          ),
        ],
      );
    }
    return Column(
      children: [
        ?banner,
        segments,
        if (!_past && !widget.readOnly && _segment == _Segment.all)
          _Actions(
            briefing: _briefing,
            onBriefing: () => unawaited(_startBriefing()),
            onStarter: widget.canAdmin && (_ownEmpty ?? false)
                ? () => unawaited(_startStarter())
                : null,
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
          child: TextField(
            key: const Key('knowledge-search'),
            controller: _search,
            textInputAction: TextInputAction.search,
            onChanged: _onSearchChanged,
            onSubmitted: _applyQuery,
            decoration: InputDecoration(
              hintText: l10n.knowledgeSearchHint,
              prefixIcon: const Icon(Icons.search),
              isDense: true,
              suffixIcon: _search.text.isEmpty
                  ? null
                  : IconButton(
                      icon: const Icon(Icons.clear),
                      onPressed: () {
                        _search.clear();
                        _applyQuery('');
                        setState(() {});
                      },
                    ),
            ),
          ),
        ),
        _Chips<KnowledgeKind>(
          rowKey: const Key('knowledge-kind-chips'),
          allLabel: l10n.knowledgeKindAll,
          values: KnowledgeKind.values,
          selected: _kind,
          label: (kind) => knowledgeKindLabel(l10n, kind),
          onSelected: _setKind,
        ),
        if (!_review)
          _Chips<KnowledgeStatus>(
            rowKey: const Key('knowledge-status-chips'),
            allLabel: l10n.knowledgeStatusAll,
            values: KnowledgeStatus.values,
            selected: _status,
            label: (status) => knowledgeStatusLabel(l10n, status),
            onSelected: _setStatus,
          ),
        if (widget.readOnly && !_past)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
            child: Row(
              children: [
                Icon(
                  Icons.lock_outline,
                  size: 14,
                  color: colors.mutedForeground,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    l10n.knowledgeReadOnly,
                    style: TextStyle(
                      fontSize: 12,
                      color: colors.mutedForeground,
                    ),
                  ),
                ),
              ],
            ),
          )
        else if (_review && !canReview)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
            child: Text(
              l10n.knowledgeReviewersOnly,
              style: TextStyle(fontSize: 12, color: colors.mutedForeground),
            ),
          ),
        Expanded(child: _body(l10n, colors, canReview)),
        if (_review && canReview && _selected.isNotEmpty)
          _SelectionBar(
            count: _selected.length,
            busy: _busy,
            onApprove: () => unawaited(_approve(_selected.toList())),
            onClear: () => setState(_selected.clear),
          ),
      ],
    );
  }

  Widget _body(AppLocalizations l10n, OrcaColors colors, bool canReview) {
    if (_loading) {
      return const Center(child: CircularProgressIndicator());
    }
    final error = _error;
    if (error != null) {
      return ErrorRetry(
        message: error is OrcaException
            ? localizedErrorText(l10n, error)
            : l10n.knowledgeLoadFailed,
        onRetry: () => unawaited(_load()),
      );
    }
    if (_entries.isEmpty) {
      final filtered = _query.isNotEmpty || _kind != null || _status != null;
      return RefreshIndicator(
        onRefresh: () => _load(keepList: true),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            Padding(
              padding: const EdgeInsets.all(32),
              child: Text(
                _review && !filtered
                    ? l10n.knowledgeReviewEmpty
                    : filtered
                    ? l10n.knowledgeEmptyFiltered
                    : l10n.knowledgeEmpty,
                textAlign: TextAlign.center,
                style: TextStyle(color: colors.mutedForeground),
              ),
            ),
          ],
        ),
      );
    }
    final hasMore = _entries.length < _total;
    final selecting = _review && canReview;
    return RefreshIndicator(
      onRefresh: () => _load(keepList: true),
      child: ListView.builder(
        key: const Key('knowledge-list'),
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
        itemCount: _entries.length + (hasMore ? 1 : 0),
        itemBuilder: (context, index) {
          if (index == _entries.length) {
            return Center(
              child: _loadingMore
                  ? const Padding(
                      padding: EdgeInsets.all(8),
                      child: CircularProgressIndicator(),
                    )
                  : TextButton(
                      key: const Key('knowledge-more'),
                      onPressed: () => unawaited(_loadMore()),
                      child: Text(
                        l10n.knowledgeLoadMore(_entries.length, _total),
                      ),
                    ),
            );
          }
          final entry = _entries[index];
          return Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: KnowledgeEntryCard(
              entry: entry,
              onTap: () => unawaited(_open(entry)),
              selected: selecting ? _selected.contains(entry.id) : null,
              onToggle: selecting ? () => _toggle(entry.id) : null,
              onApprove: _review && canReview && entry.uncertain
                  ? () => unawaited(_approve([entry.id]))
                  : null,
              onReject: _review && canReview && entry.uncertain
                  ? () => unawaited(_reject(entry))
                  : null,
              busy: _busy,
            ),
          );
        },
      ),
    );
  }
}

/// The segments of the tab as chips in one row; the row scrolls on narrow screens and keeps the chosen one in view.
class _SegmentRow extends StatefulWidget {
  const _SegmentRow({
    required this.segments,
    required this.selected,
    required this.onSelected,
    super.key,
  });

  final List<(_Segment, String)> segments;
  final _Segment selected;
  final ValueChanged<_Segment> onSelected;

  @override
  State<_SegmentRow> createState() => _SegmentRowState();
}

class _SegmentRowState extends State<_SegmentRow> {
  final Map<_Segment, GlobalKey> _keys = {
    for (final segment in _Segment.values) segment: GlobalKey(),
  };

  @override
  void didUpdateWidget(_SegmentRow oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.selected != widget.selected) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final context = _keys[widget.selected]?.currentContext;
        if (context != null && context.mounted) {
          unawaited(
            Scrollable.ensureVisible(
              context,
              duration: const Duration(milliseconds: 200),
              alignment: 0.5,
            ),
          );
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) => SizedBox(
    height: 48,
    child: ListView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
      children: [
        for (final (segment, label) in widget.segments)
          Padding(
            key: _keys[segment],
            padding: const EdgeInsets.only(right: 4),
            child: ChoiceChip(
              key: Key('knowledge-segment-${segment.name}'),
              label: Text(label, maxLines: 1),
              selected: widget.selected == segment,
              showCheckmark: false,
              visualDensity: VisualDensity.compact,
              padding: EdgeInsets.zero,
              labelPadding: const EdgeInsets.symmetric(horizontal: 8),
              labelStyle: const TextStyle(fontSize: 13),
              onSelected: (_) => widget.onSelected(segment),
            ),
          ),
      ],
    ),
  );
}

/// "Briefing" and, for an empty project of an owner or admin, the starter.
class _Actions extends StatelessWidget {
  const _Actions({
    required this.briefing,
    required this.onBriefing,
    required this.onStarter,
  });

  final bool briefing;
  final VoidCallback onBriefing;
  final VoidCallback? onStarter;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: SizedBox(
        width: double.infinity,
        child: Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            Tooltip(
              message: l10n.knowledgeBriefingTooltip,
              child: OutlinedButton.icon(
                key: const Key('knowledge-briefing'),
                onPressed: briefing ? null : onBriefing,
                icon: const Icon(Icons.description_outlined, size: 18),
                label: Text(l10n.knowledgeBriefing),
              ),
            ),
            if (onStarter != null)
              FilledButton.tonalIcon(
                key: const Key('knowledge-starter'),
                onPressed: onStarter,
                icon: const Icon(Icons.library_add_outlined, size: 18),
                label: Text(l10n.knowledgeStarterButton),
              ),
          ],
        ),
      ),
    );
  }
}

/// Shows a short message at the bottom.
void showKnowledgeMessage(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
}

class _Chips<T> extends StatelessWidget {
  const _Chips({
    required this.rowKey,
    required this.allLabel,
    required this.values,
    required this.selected,
    required this.label,
    required this.onSelected,
  });

  final Key rowKey;
  final String allLabel;
  final List<T> values;
  final T? selected;
  final String Function(T value) label;
  final ValueChanged<T?> onSelected;

  @override
  Widget build(BuildContext context) => SizedBox(
    key: rowKey,
    height: 44,
    child: ListView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
      children: [
        Padding(
          padding: const EdgeInsets.only(right: 6),
          child: ChoiceChip(
            label: Text(allLabel),
            selected: selected == null,
            onSelected: (_) => onSelected(null),
          ),
        ),
        for (final value in values)
          Padding(
            padding: const EdgeInsets.only(right: 6),
            child: ChoiceChip(
              label: Text(label(value)),
              selected: selected == value,
              onSelected: (on) => onSelected(on ? value : null),
            ),
          ),
      ],
    ),
  );
}

/// An entry in the list: title, badges, a preview of the text; in the review with checkbox and buttons.
class KnowledgeEntryCard extends StatelessWidget {
  const KnowledgeEntryCard({
    required this.entry,
    required this.onTap,
    this.selected,
    this.onToggle,
    this.onApprove,
    this.onReject,
    this.busy = false,
    super.key,
  });

  final KnowledgeEntry entry;
  final VoidCallback onTap;

  /// `null` = no selecting.
  final bool? selected;
  final VoidCallback? onToggle;
  final VoidCallback? onApprove;
  final VoidCallback? onReject;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    final warning = colors.tone(Tone.warning);
    final scopeLabel = switch (entry.scope) {
      KnowledgeScope.workspace => l10n.knowledgeScopeWorkspace,
      KnowledgeScope.instance => l10n.knowledgeScopeInstance,
      KnowledgeScope.project => null,
    };
    final body = entry.body.trim();
    return Container(
      key: Key('knowledge-entry-${entry.id}'),
      decoration: BoxDecoration(
        color: entry.uncertain
            ? warning.background.withValues(alpha: 0.4)
            : null,
        borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
      ),
      child: OrcaCard(
        onTap: onTap,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (selected != null)
              Padding(
                padding: const EdgeInsets.only(right: 8, top: 2),
                child: SizedBox.square(
                  dimension: 24,
                  child: Checkbox(
                    key: Key('knowledge-select-${entry.id}'),
                    value: selected,
                    onChanged: (_) => onToggle?.call(),
                  ),
                ),
              ),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  KnowledgeBadges(entry: entry),
                  const SizedBox(height: 8),
                  Text(entry.title, style: textTheme.titleSmall),
                  if (entry.flaggedReason != null) ...[
                    const SizedBox(height: 4),
                    KnowledgeFlagNote(entry: entry, compact: true),
                  ],
                  if (body.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      body,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: colors.mutedForeground),
                    ),
                  ],
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 12,
                    runSpacing: 4,
                    children: [
                      _Meta(Icons.person_outline, entry.createdBy.name),
                      if (entry.sourceCount > 0)
                        _Meta(Icons.link, '${entry.sourceCount}'),
                      if (scopeLabel != null) _Meta(Icons.public, scopeLabel),
                    ],
                  ),
                  if (onApprove != null || onReject != null) ...[
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        FilledButton.tonalIcon(
                          key: Key('knowledge-approve-${entry.id}'),
                          onPressed: busy ? null : onApprove,
                          icon: const Icon(Icons.check, size: 18),
                          label: Text(l10n.knowledgeApprove),
                        ),
                        const SizedBox(width: 8),
                        OutlinedButton.icon(
                          key: Key('knowledge-reject-${entry.id}'),
                          onPressed: busy ? null : onReject,
                          icon: const Icon(Icons.close, size: 18),
                          label: Text(l10n.knowledgeReject),
                        ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Meta extends StatelessWidget {
  const _Meta(this.icon, this.text);

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    final color = OrcaColors.of(context).mutedForeground;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 14, color: color),
        const SizedBox(width: 4),
        Flexible(
          child: Text(
            text,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 12, color: color),
          ),
        ),
      ],
    );
  }
}

class _SelectionBar extends StatelessWidget {
  const _SelectionBar({
    required this.count,
    required this.busy,
    required this.onApprove,
    required this.onClear,
  });

  final int count;
  final bool busy;
  final VoidCallback onApprove;
  final VoidCallback onClear;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Material(
      elevation: 4,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        child: Row(
          children: [
            IconButton(
              tooltip: l10n.knowledgeClearSelection,
              icon: const Icon(Icons.close),
              onPressed: onClear,
            ),
            Expanded(
              child: FilledButton.icon(
                key: const Key('knowledge-approve-selected'),
                onPressed: busy ? null : onApprove,
                icon: const Icon(Icons.done_all),
                label: Text(l10n.knowledgeApproveSelected(count)),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
