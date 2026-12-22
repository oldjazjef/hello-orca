import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/settings.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/settings/team_draft.dart';
import 'package:orca_mobile/src/settings/validators.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/settings/team_editor_screen.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Model providers for the agent editor; without access (or on old servers) only the CLI login is offered.
Future<List<ModelProviderSummary>> _providersOrNone(
  OrcaApiClient api,
  String workspaceId,
) async {
  try {
    return await api.listModelProviders(workspaceId);
  } on OrcaException {
    return const <ModelProviderSummary>[];
  }
}

/// Card of a team with its agents as chips.
class TeamCard extends StatelessWidget {
  const TeamCard({
    required this.team,
    this.onEdit,
    this.onRemove,
    this.removeLabel,
    super.key,
  });

  final Team team;
  final VoidCallback? onEdit;
  final VoidCallback? onRemove;
  final String? removeLabel;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return OrcaCard(
      onTap: onEdit,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Avatar(name: team.name, size: 40),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      team.name,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    Text(
                      '@${team.handle} · ${l10n.agentCount(team.agents.length)}',
                      style: TextStyle(color: colors.mutedForeground),
                    ),
                  ],
                ),
              ),
              if (onRemove != null)
                IconButton(
                  tooltip: removeLabel ?? l10n.remove,
                  icon: const Icon(Icons.delete_outline),
                  onPressed: onRemove,
                ),
            ],
          ),
          if (team.description.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              team.description,
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: colors.mutedForeground),
            ),
          ],
          const SizedBox(height: 10),
          if (team.agents.isEmpty)
            Text(
              l10n.teamsNoAgents,
              style: TextStyle(color: colors.mutedForeground),
            )
          else
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final agent in team.agents)
                  Pill(
                    label: [
                      '@${agent.handle}',
                      agent.capability,
                      ?agent.model,
                      ?agent.effort,
                    ].join(' · '),
                  ),
              ],
            ),
        ],
      ),
    );
  }
}

/// Teams of a project (FR-TEAM-03) like in the web app: add from a template, edit with agents, remove.
class ProjectTeamsScreen extends StatefulWidget {
  const ProjectTeamsScreen({
    required this.api,
    required this.workspaceId,
    required this.projectId,
    required this.readOnly,
    super.key,
  });

  final OrcaApiClient api;
  final String workspaceId;
  final String projectId;

  /// Remote work is off: the project can only be viewed.
  final bool readOnly;

  @override
  State<ProjectTeamsScreen> createState() => _ProjectTeamsScreenState();
}

class _ProjectTeamsScreenState extends State<ProjectTeamsScreen> {
  int _version = 0;

  void _reload() => setState(() => _version++);

  Future<void> _edit(Team team) async {
    final l10n = AppLocalizations.of(context);
    final providers = await _providersOrNone(widget.api, widget.workspaceId);
    if (!mounted) {
      return;
    }
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => TeamEditorScreen(
          title: l10n.teamEdit,
          initial: TeamDraft.of(team),
          providers: providers,
          loadCandidates: () => widget.api.contextMentionCandidates(
            widget.workspaceId,
            widget.projectId,
          ),
          onSave: (input) => widget.api.updateProjectTeam(
            widget.workspaceId,
            widget.projectId,
            team.id,
            input,
          ),
        ),
      ),
    );
    if (saved ?? false) {
      _reload();
    }
  }

  Future<void> _remove(Team team) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await confirmAction(
      context,
      text: l10n.teamsRemoveConfirm(team.name),
      confirmLabel: l10n.remove,
    );
    if (!confirmed || !mounted) {
      return;
    }
    try {
      await widget.api.deleteProjectTeam(
        widget.workspaceId,
        widget.projectId,
        team.id,
      );
      _reload();
    } on OrcaException catch (error) {
      if (mounted) {
        showSettingsError(context, error, l10n.saveFailed);
      }
    }
  }

  Future<void> _addFromTemplate() async {
    final added = await showModalBottomSheet<Team>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _AddTeamSheet(
        api: widget.api,
        workspaceId: widget.workspaceId,
        projectId: widget.projectId,
      ),
    );
    if (added != null) {
      _reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.sectionTeams)),
      floatingActionButton: widget.readOnly
          ? null
          : FloatingActionButton.extended(
              key: const Key('team-add'),
              onPressed: _addFromTemplate,
              icon: const Icon(Icons.add),
              label: Text(l10n.teamsAddFromTemplate),
            ),
      body: LoadedView<List<Team>>(
        key: ValueKey(_version),
        load: () =>
            widget.api.listProjectTeams(widget.workspaceId, widget.projectId),
        builder: (context, teams, _) => ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
          children: [
            if (widget.readOnly) SettingsNote(text: l10n.settingsReadOnly),
            SettingsHint(l10n.sectionTeamsHint),
            if (teams.isEmpty) Text(l10n.teamsNone),
            for (final team in teams)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: TeamCard(
                  key: Key('project-team-${team.handle}'),
                  team: team,
                  onEdit: widget.readOnly ? null : () => _edit(team),
                  onRemove: widget.readOnly ? null : () => _remove(team),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _AddTeamSheet extends StatefulWidget {
  const _AddTeamSheet({
    required this.api,
    required this.workspaceId,
    required this.projectId,
  });

  final OrcaApiClient api;
  final String workspaceId;
  final String projectId;

  @override
  State<_AddTeamSheet> createState() => _AddTeamSheetState();
}

class _AddTeamSheetState extends State<_AddTeamSheet> {
  late final Future<List<Team>> _templates = widget.api.listTeamTemplates(
    widget.workspaceId,
  );
  final _handle = TextEditingController();
  String? _templateId;
  FieldProblem? _handleProblem;
  bool _busy = false;

  @override
  void dispose() {
    _handle.dispose();
    super.dispose();
  }

  Future<void> _add() async {
    final l10n = AppLocalizations.of(context);
    final templateId = _templateId;
    final handle = _handle.text.trim();
    setState(() {
      _handleProblem = handle.isEmpty ? null : checkHandle(handle);
    });
    if (templateId == null || _handleProblem != null) {
      return;
    }
    final team = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => widget.api.addTeamFromTemplate(
        widget.workspaceId,
        widget.projectId,
        templateId: templateId,
        handle: handle.isEmpty ? null : normalizeHandle(handle),
      ),
      failure: l10n.saveFailed,
    );
    if (team != null && mounted) {
      Navigator.of(context).pop(team);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        0,
        20,
        20 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: FutureBuilder<List<Team>>(
        future: _templates,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const SizedBox(
              height: 120,
              child: Center(child: CircularProgressIndicator()),
            );
          }
          final templates = snapshot.data ?? const <Team>[];
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                l10n.teamsAddFromTemplate,
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 16),
              if (snapshot.hasError)
                Text(l10n.loadFailed)
              else if (templates.isEmpty)
                Text(l10n.teamsNoTemplates)
              else ...[
                DropdownButtonFormField<String>(
                  key: const Key('team-template'),
                  initialValue: _templateId,
                  isExpanded: true,
                  decoration: InputDecoration(labelText: l10n.teamsTemplate),
                  items: [
                    for (final template in templates)
                      DropdownMenuItem(
                        value: template.id,
                        child: Text(
                          '${template.name} (@${template.handle})',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                  ],
                  onChanged: (value) => setState(() => _templateId = value),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _handle,
                  autocorrect: false,
                  decoration: InputDecoration(
                    labelText: l10n.teamsHandleOverride,
                    helperText: l10n.teamsHandleOverrideHint,
                    helperMaxLines: 3,
                    errorText: problemOrNull(l10n, _handleProblem),
                    errorMaxLines: 3,
                  ),
                ),
                const SizedBox(height: 20),
                FilledButton(
                  key: const Key('team-add-submit'),
                  onPressed: _busy || _templateId == null ? null : _add,
                  child: Text(l10n.teamsAdd),
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}

/// Team templates of the workspace (FR-TEAM-01/02): everyone can read them, owners and admins edit them.
class TeamTemplatesScreen extends StatefulWidget {
  const TeamTemplatesScreen({
    required this.api,
    required this.workspaceId,
    required this.canManage,
    super.key,
  });

  final OrcaApiClient api;
  final String workspaceId;
  final bool canManage;

  @override
  State<TeamTemplatesScreen> createState() => _TeamTemplatesScreenState();
}

class _TeamTemplatesScreenState extends State<TeamTemplatesScreen> {
  int _version = 0;

  void _reload() => setState(() => _version++);

  Future<void> _open(Team? template) async {
    final l10n = AppLocalizations.of(context);
    final providers = await _providersOrNone(widget.api, widget.workspaceId);
    if (!mounted) {
      return;
    }
    final saved = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => TeamEditorScreen(
          title: template == null ? l10n.templateNew : l10n.templateEdit,
          initial: template == null ? TeamDraft() : TeamDraft.of(template),
          providers: providers,
          onSave: (input) async {
            if (template == null) {
              await widget.api.createTeamTemplate(widget.workspaceId, input);
            } else {
              await widget.api.updateTeamTemplate(
                widget.workspaceId,
                template.id,
                input,
              );
            }
          },
        ),
      ),
    );
    if (saved ?? false) {
      _reload();
    }
  }

  Future<void> _delete(Team template) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await confirmAction(
      context,
      text: l10n.templateDeleteConfirm(template.name),
      confirmLabel: l10n.remove,
    );
    if (!confirmed || !mounted) {
      return;
    }
    try {
      await widget.api.deleteTeamTemplate(widget.workspaceId, template.id);
      _reload();
    } on OrcaException catch (error) {
      if (mounted) {
        showSettingsError(context, error, l10n.saveFailed);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.sectionTemplates)),
      floatingActionButton: widget.canManage
          ? FloatingActionButton.extended(
              key: const Key('template-new'),
              onPressed: () => unawaited(_open(null)),
              icon: const Icon(Icons.add),
              label: Text(l10n.templateNew),
            )
          : null,
      body: LoadedView<List<Team>>(
        key: ValueKey(_version),
        load: () => widget.api.listTeamTemplates(widget.workspaceId),
        builder: (context, templates, _) => ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
          children: [
            if (!widget.canManage)
              SettingsNote(text: l10n.settingsOnlyManagers),
            SettingsHint(l10n.templatesHint),
            if (templates.isEmpty) Text(l10n.templatesNone),
            for (final template in templates)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: TeamCard(
                  key: Key('template-${template.handle}'),
                  team: template,
                  onEdit: widget.canManage ? () => _open(template) : null,
                  onRemove: widget.canManage ? () => _delete(template) : null,
                ),
              ),
          ],
        ),
      ),
    );
  }
}
