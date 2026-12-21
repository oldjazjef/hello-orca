import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/knowledge.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/ui/knowledge_widgets.dart';
import 'package:orca_mobile/src/ui/settings/project_sections.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';

String _proactivityLabel(AppLocalizations l10n, KnowledgeProactivity level) =>
    switch (level) {
      KnowledgeProactivity.off => l10n.knowledgeProactivityOff,
      KnowledgeProactivity.silent => l10n.knowledgeProactivitySilent,
      KnowledgeProactivity.hints => l10n.knowledgeProactivityHints,
      KnowledgeProactivity.ask => l10n.knowledgeProactivityAsk,
      KnowledgeProactivity.auto => l10n.knowledgeProactivityAuto,
    };

String _proactivityHelp(AppLocalizations l10n, KnowledgeProactivity level) =>
    switch (level) {
      KnowledgeProactivity.off => l10n.knowledgeProactivityOffHelp,
      KnowledgeProactivity.silent => l10n.knowledgeProactivitySilentHelp,
      KnowledgeProactivity.hints => l10n.knowledgeProactivityHintsHelp,
      KnowledgeProactivity.ask => l10n.knowledgeProactivityAskHelp,
      KnowledgeProactivity.auto => l10n.knowledgeProactivityAutoHelp,
    };

/// Knowledge settings of a project: how proactive agents are, which sources are trusted, who reviews, with whom the
/// knowledge is shared and whether proposed entries count as "waiting on you". Only owners and admins may save.
class KnowledgeSettingsScreen extends StatefulWidget {
  const KnowledgeSettingsScreen({required this.settings, super.key});

  final ProjectSettingsContext settings;

  @override
  State<KnowledgeSettingsScreen> createState() =>
      _KnowledgeSettingsScreenState();
}

class _KnowledgeSettingsScreenState extends State<KnowledgeSettingsScreen> {
  ProjectSettingsContext get _s => widget.settings;
  KnowledgeSettings? _current;
  List<Project> _others = const [];
  bool _busy = false;

  Future<KnowledgeSettings> _load() async {
    final settings = await _s.api.getKnowledgeSettings(
      _s.workspaceId,
      _s.projectId,
    );
    var others = const <Project>[];
    try {
      others = [
        for (final project in await _s.api.listProjects(_s.workspaceId))
          if (project.id != _s.projectId) project,
      ];
    } on Object {
      // Without the list the "selected projects" choice only shows the saved count.
    }
    _current = settings;
    _others = others;
    return settings;
  }

  void _update(KnowledgeSettings Function(KnowledgeSettings current) change) {
    final current = _current;
    if (current != null && _s.canManage) {
      setState(() => _current = change(current));
    }
  }

  Future<void> _resetSuppressed() async {
    final l10n = AppLocalizations.of(context);
    final current = _current;
    if (current == null) {
      return;
    }
    final saved = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => _s.api.resetSuppressedKnowledge(_s.workspaceId, _s.projectId),
      failure: l10n.saveFailed,
    );
    if (saved != null && mounted) {
      setState(
        () => _current = current.copyWith(
          suppressedEntryIds: saved.suppressedEntryIds,
        ),
      );
      showSettingsInfo(context, l10n.knowledgeSuppressedResetDone);
    }
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    final current = _current;
    if (current == null) {
      return;
    }
    final saved = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () =>
          _s.api.updateKnowledgeSettings(_s.workspaceId, _s.projectId, current),
      failure: l10n.saveFailed,
    );
    if (saved != null && mounted) {
      setState(() => _current = saved);
      showSettingsInfo(context, l10n.saved);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final editable = _s.canManage;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.sectionKnowledge),
        actions: [
          if (editable)
            TextButton(
              key: const Key('knowledge-settings-save'),
              onPressed: _busy ? null : () => unawaited(_save()),
              child: Text(l10n.save),
            ),
          const SizedBox(width: 8),
        ],
      ),
      body: LoadedView<KnowledgeSettings>(
        load: _load,
        builder: (context, _, _) {
          final current = _current!;
          final heading = Theme.of(context).textTheme.titleSmall;
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              ...sectionNotes(l10n, _s),
              Text(l10n.knowledgeProactivity, style: heading),
              const SizedBox(height: 4),
              RadioGroup<KnowledgeProactivity>(
                groupValue: current.proactivity,
                onChanged: (level) {
                  if (level != null) {
                    _update((s) => s.copyWith(proactivity: level));
                  }
                },
                child: Column(
                  children: [
                    for (final level in KnowledgeProactivity.values)
                      RadioListTile<KnowledgeProactivity>(
                        key: Key('knowledge-proactivity-${level.wire}'),
                        contentPadding: EdgeInsets.zero,
                        value: level,
                        enabled: editable,
                        title: Text(_proactivityLabel(l10n, level)),
                        subtitle: Text(_proactivityHelp(l10n, level)),
                      ),
                  ],
                ),
              ),
              const Divider(height: 32),
              Text(l10n.knowledgeMaxHints, style: heading),
              const SizedBox(height: 4),
              Text(
                l10n.knowledgeMaxHintsHint,
                style: TextStyle(color: colors.mutedForeground),
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  IconButton.outlined(
                    key: const Key('knowledge-max-hints-minus'),
                    tooltip: '−',
                    icon: const Icon(Icons.remove),
                    onPressed: editable && current.maxHints > 1
                        ? () => _update(
                            (s) => s.copyWith(maxHints: s.maxHints - 1),
                          )
                        : null,
                  ),
                  SizedBox(
                    width: 48,
                    child: Text(
                      '${current.maxHints}',
                      key: const Key('knowledge-max-hints'),
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                  ),
                  IconButton.outlined(
                    key: const Key('knowledge-max-hints-plus'),
                    tooltip: '+',
                    icon: const Icon(Icons.add),
                    onPressed:
                        editable && current.maxHints < knowledgeMaxHintsLimit
                        ? () => _update(
                            (s) => s.copyWith(maxHints: s.maxHints + 1),
                          )
                        : null,
                  ),
                ],
              ),
              const SizedBox(height: 16),
              Text(l10n.knowledgeSuppressed, style: heading),
              const SizedBox(height: 4),
              Text(
                current.suppressedEntryIds.isEmpty
                    ? l10n.knowledgeSuppressedNone
                    : l10n.knowledgeSuppressedCount(
                        current.suppressedEntryIds.length,
                      ),
                key: const Key('knowledge-suppressed-count'),
                style: TextStyle(color: colors.mutedForeground),
              ),
              if (editable && current.suppressedEntryIds.isNotEmpty)
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    key: const Key('knowledge-suppressed-reset'),
                    onPressed: _busy
                        ? null
                        : () => unawaited(_resetSuppressed()),
                    icon: const Icon(Icons.restart_alt),
                    label: Text(l10n.knowledgeSuppressedReset),
                  ),
                ),
              const Divider(height: 32),
              Text(l10n.knowledgeTrustedSources, style: heading),
              const SizedBox(height: 4),
              Text(
                l10n.knowledgeTrustedSourcesHint,
                style: TextStyle(color: colors.mutedForeground),
              ),
              for (final kind in KnowledgeSourceKind.values)
                CheckboxListTile(
                  key: Key('knowledge-trusted-${kind.wire}'),
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                  title: Text(knowledgeSourceLabel(l10n, kind)),
                  value: current.trustedSources.contains(kind),
                  onChanged: editable
                      ? (on) => _update(
                          (s) => s.copyWith(
                            trustedSources: {
                              for (final source in s.trustedSources)
                                if (source != kind) source,
                              if (on ?? false) kind,
                            },
                          ),
                        )
                      : null,
                ),
              const Divider(height: 32),
              Text(l10n.knowledgeReviewers, style: heading),
              const SizedBox(height: 8),
              SegmentedButton<KnowledgeReviewers>(
                key: const Key('knowledge-reviewers'),
                showSelectedIcon: false,
                segments: [
                  ButtonSegment(
                    value: KnowledgeReviewers.ownerAdmin,
                    label: Text(l10n.knowledgeReviewersOwnerAdmin),
                  ),
                  ButtonSegment(
                    value: KnowledgeReviewers.members,
                    label: Text(l10n.knowledgeReviewersMembers),
                  ),
                ],
                selected: {current.reviewers},
                onSelectionChanged: editable
                    ? (value) =>
                          _update((s) => s.copyWith(reviewers: value.first))
                    : null,
              ),
              const Divider(height: 32),
              Text(l10n.knowledgeSharing, style: heading),
              const SizedBox(height: 4),
              Text(
                l10n.knowledgeSharingHint,
                style: TextStyle(color: colors.mutedForeground),
              ),
              const SizedBox(height: 4),
              RadioGroup<KnowledgeShareWith>(
                groupValue: current.shareWith,
                onChanged: (share) {
                  if (share != null) {
                    _update((s) => s.copyWith(shareWith: share));
                  }
                },
                child: Column(
                  children: [
                    for (final (share, label) in [
                      (KnowledgeShareWith.none, l10n.knowledgeShareNone),
                      (KnowledgeShareWith.all, l10n.knowledgeShareAll),
                      (
                        KnowledgeShareWith.selected,
                        l10n.knowledgeShareSelected,
                      ),
                    ])
                      RadioListTile<KnowledgeShareWith>(
                        key: Key('knowledge-share-${share.wire}'),
                        contentPadding: EdgeInsets.zero,
                        value: share,
                        enabled: editable,
                        title: Text(label),
                      ),
                  ],
                ),
              ),
              if (current.shareWith == KnowledgeShareWith.selected) ...[
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(l10n.knowledgeShareProjects, style: heading),
                ),
                if (_others.isEmpty)
                  Text(
                    l10n.knowledgeNoOtherProjects,
                    style: TextStyle(color: colors.mutedForeground),
                  )
                else
                  for (final project in _others)
                    CheckboxListTile(
                      key: Key('knowledge-share-project-${project.id}'),
                      contentPadding: EdgeInsets.zero,
                      controlAffinity: ListTileControlAffinity.leading,
                      title: Text(project.name),
                      value: current.shareProjectIds.contains(project.id),
                      onChanged: editable
                          ? (on) => _update(
                              (s) => s.copyWith(
                                shareProjectIds: [
                                  for (final id in s.shareProjectIds)
                                    if (id != project.id) id,
                                  if (on ?? false) project.id,
                                ],
                              ),
                            )
                          : null,
                    ),
              ],
              const Divider(height: 32),
              SwitchListTile(
                key: const Key('knowledge-counts-as-waiting'),
                contentPadding: EdgeInsets.zero,
                title: Text(l10n.knowledgeReviewCountsAsWaiting),
                subtitle: Text(l10n.knowledgeReviewCountsAsWaitingHint),
                value: current.reviewCountsAsWaiting,
                onChanged: editable
                    ? (on) =>
                          _update((s) => s.copyWith(reviewCountsAsWaiting: on))
                    : null,
              ),
            ],
          );
        },
      ),
    );
  }
}
