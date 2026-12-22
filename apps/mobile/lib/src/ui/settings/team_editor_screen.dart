import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/settings.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/settings/team_draft.dart';
import 'package:orca_mobile/src/settings/validators.dart';
import 'package:orca_mobile/src/ui/mention_text_field.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Saves a team (`TeamInput` as JSON); throws an [OrcaException] when the server refuses it.
typedef SaveTeam = Future<void> Function(Map<String, Object?> team);

/// Editor of a team with its agents (project team or workspace template), like the team editor of the web app.
/// Agents open in their own screen. Returns `true` after saving.
class TeamEditorScreen extends StatefulWidget {
  const TeamEditorScreen({
    required this.title,
    required this.initial,
    required this.providers,
    required this.onSave,
    this.loadCandidates,
    super.key,
  });

  final String title;
  final TeamDraft initial;

  /// Model providers of the workspace; an empty list offers only the CLI login.
  final List<ModelProviderSummary> providers;
  final SaveTeam onSave;

  /// What `@` in the prompts can point to; `null` for a workspace template.
  final ContextCandidatesLoader? loadCandidates;

  @override
  State<TeamEditorScreen> createState() => _TeamEditorScreenState();
}

class _TeamEditorScreenState extends State<TeamEditorScreen> {
  late final TeamDraft _team = widget.initial;
  late final _name = TextEditingController(text: _team.name);
  late final _handle = TextEditingController(text: _team.handle);
  late final _task = TextEditingController(text: _team.task);
  late final _goal = TextEditingController(text: _team.goal);
  late final _description = TextEditingController(text: _team.description);
  late final _workingMode = TextEditingController(text: _team.workingMode);
  TeamProblems _problems = const {};
  bool _checked = false;
  bool _busy = false;

  @override
  void dispose() {
    for (final controller in [
      _name,
      _handle,
      _task,
      _goal,
      _description,
      _workingMode,
    ]) {
      controller.dispose();
    }
    super.dispose();
  }

  void _syncFields() {
    _team
      ..name = _name.text
      ..handle = _handle.text
      ..task = _task.text
      ..goal = _goal.text
      ..description = _description.text
      ..workingMode = _workingMode.text;
  }

  void _revalidate() {
    if (_checked) {
      _syncFields();
      setState(() => _problems = validateTeam(_team));
    }
  }

  Future<void> _editAgent(int? index) async {
    _syncFields();
    final original = index == null ? AgentDraft() : _team.agents[index];
    final taken = <String>{
      normalizeHandle(_team.handle),
      for (final (other, agent) in _team.agents.indexed)
        if (other != index) normalizeHandle(agent.handle),
    };
    final edited = await Navigator.of(context).push<AgentDraft>(
      MaterialPageRoute(
        builder: (_) => AgentEditorScreen(
          initial: original.copy(),
          takenHandles: taken,
          providers: widget.providers,
          loadCandidates: widget.loadCandidates,
        ),
      ),
    );
    if (edited == null || !mounted) {
      return;
    }
    setState(() {
      if (index == null) {
        _team.agents.add(edited);
      } else {
        _team.agents[index] = edited;
      }
    });
    _revalidate();
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    _syncFields();
    final problems = validateTeam(_team);
    setState(() {
      _checked = true;
      _problems = problems;
    });
    if (problems.isNotEmpty) {
      showSettingsInfo(context, l10n.teamCheckMarked);
      return;
    }
    setState(() => _busy = true);
    try {
      await widget.onSave(_team.toJson());
      if (mounted) {
        Navigator.of(context).pop(true);
      }
    } on OrcaException catch (error) {
      if (mounted) {
        setState(() => _busy = false);
        showSettingsError(context, error, l10n.saveFailed);
      }
    }
  }

  Widget _field(
    String key,
    TextEditingController controller,
    String label, {
    String? hint,
    int maxLines = 1,
    bool prompt = false,
  }) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: MentionTextField(
        fieldKey: Key('team-$key'),
        loadCandidates: prompt ? widget.loadCandidates : null,
        controller: controller,
        minLines: 1,
        maxLines: maxLines,
        onChanged: (_) => _revalidate(),
        decoration: InputDecoration(
          labelText: label,
          helperText: hint,
          helperMaxLines: 3,
          errorText: problemOrNull(l10n, _problems[key]),
          errorMaxLines: 3,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title),
        actions: [
          TextButton(
            key: const Key('team-save'),
            onPressed: _busy ? null : _save,
            child: Text(l10n.save),
          ),
          const SizedBox(width: 8),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          _field('name', _name, l10n.teamNameLabel),
          _field('handle', _handle, l10n.teamHandle, hint: l10n.teamHandleHint),
          if (widget.loadCandidates != null)
            SettingsHint(l10n.mentionFieldHint),
          _field('task', _task, l10n.teamTask, maxLines: 6, prompt: true),
          _field('goal', _goal, l10n.teamGoal, maxLines: 6, prompt: true),
          _field(
            'description',
            _description,
            l10n.teamDescription,
            maxLines: 6,
            prompt: true,
          ),
          _field(
            'workingMode',
            _workingMode,
            l10n.teamWorkingMode,
            maxLines: 6,
            prompt: true,
          ),
          const SizedBox(height: 8),
          Text(
            l10n.agentsHeading,
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 8),
          if (_team.agents.isEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(
                l10n.agentsNone,
                style: TextStyle(color: colors.mutedForeground),
              ),
            ),
          for (final (index, agent) in _team.agents.indexed)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: _AgentRow(
                agent: agent,
                invalid: _problems.keys.any(
                  (key) => key.startsWith('agents.$index.'),
                ),
                onTap: () => _editAgent(index),
                onRemove: () {
                  setState(() => _team.agents.removeAt(index));
                  _revalidate();
                },
              ),
            ),
          Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton.icon(
              key: const Key('agent-add'),
              onPressed: () => _editAgent(null),
              icon: const Icon(Icons.add),
              label: Text(l10n.agentAdd),
            ),
          ),
        ],
      ),
    );
  }
}

class _AgentRow extends StatelessWidget {
  const _AgentRow({
    required this.agent,
    required this.invalid,
    required this.onTap,
    required this.onRemove,
  });

  final AgentDraft agent;
  final bool invalid;
  final VoidCallback onTap;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final model = agent.model.trim();
    final details = [
      agent.capability.trim(),
      if (model.isNotEmpty) model,
      ?agent.effort,
      permissionLabel(l10n, agent.permissionMode),
    ].join(' · ');
    return OrcaCard(
      onTap: onTap,
      child: Row(
        children: [
          Avatar(name: agent.name.isEmpty ? '?' : agent.name, size: 36),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  agent.name.isEmpty ? l10n.agentNew : agent.name,
                  style: const TextStyle(fontWeight: FontWeight.w600),
                ),
                Text(
                  '@${normalizeHandle(agent.handle)}',
                  style: TextStyle(color: colors.mutedForeground, fontSize: 13),
                ),
                Text(
                  details,
                  style: TextStyle(color: colors.mutedForeground, fontSize: 12),
                  overflow: TextOverflow.ellipsis,
                ),
                if (invalid)
                  Text(
                    l10n.teamCheckMarked,
                    style: TextStyle(
                      color: colors.danger.foreground,
                      fontSize: 12,
                    ),
                  ),
              ],
            ),
          ),
          IconButton(
            tooltip: l10n.remove,
            icon: const Icon(Icons.delete_outline),
            onPressed: onRemove,
          ),
        ],
      ),
    );
  }
}

/// Editor of one agent: name, handle, capability, repositories, provider, model, role and permission.
/// Returns the edited agent, or nothing when left with "back".
class AgentEditorScreen extends StatefulWidget {
  const AgentEditorScreen({
    required this.initial,
    required this.takenHandles,
    required this.providers,
    this.loadCandidates,
    super.key,
  });

  final AgentDraft initial;
  final Set<String> takenHandles;
  final List<ModelProviderSummary> providers;

  /// What `@` in the prompts can point to; `null` for a workspace template.
  final ContextCandidatesLoader? loadCandidates;

  @override
  State<AgentEditorScreen> createState() => _AgentEditorScreenState();
}

class _AgentEditorScreenState extends State<AgentEditorScreen> {
  late final AgentDraft _agent = widget.initial;
  late final _name = TextEditingController(text: _agent.name);
  late final _handle = TextEditingController(text: _agent.handle);
  late final _capability = TextEditingController(text: _agent.capability);
  late final _repositories = TextEditingController(
    text: _agent.repositoryAliases,
  );
  late final _model = TextEditingController(text: _agent.model);
  late final _role = TextEditingController(text: _agent.rolePrompt);
  late final _commands = TextEditingController(text: _agent.allowedCommands);
  Map<String, FieldProblem> _problems = const {};
  bool _checked = false;

  @override
  void dispose() {
    for (final controller in [
      _name,
      _handle,
      _capability,
      _repositories,
      _model,
      _role,
      _commands,
    ]) {
      controller.dispose();
    }
    super.dispose();
  }

  void _sync() {
    _agent
      ..name = _name.text
      ..handle = _handle.text
      ..capability = _capability.text
      ..repositoryAliases = _repositories.text
      ..model = _model.text
      ..rolePrompt = _role.text
      ..allowedCommands = _commands.text;
  }

  void _changed() {
    _sync();
    if (_checked) {
      setState(() => _problems = validateAgent(_agent, widget.takenHandles));
    } else {
      setState(() {});
    }
  }

  ModelProviderSummary? get _provider => widget.providers
      .where((provider) => provider.id == _agent.providerId)
      .firstOrNull;

  /// Providers that fit the agent's CLI; any provider for other capabilities, and always the chosen one.
  List<ModelProviderSummary> get _providerChoices {
    final capability = _agent.capability.trim();
    final cliKnown = capability == 'claude' || capability == 'codex';
    return widget.providers
        .where(
          (provider) =>
              !cliKnown ||
              provider.kind.cli == capability ||
              provider.id == _agent.providerId,
        )
        .toList();
  }

  void _done() {
    _sync();
    final problems = validateAgent(_agent, widget.takenHandles);
    setState(() {
      _checked = true;
      _problems = problems;
    });
    if (problems.isEmpty) {
      Navigator.of(context).pop(_agent);
    } else {
      showSettingsInfo(context, AppLocalizations.of(context).teamCheckMarked);
    }
  }

  Widget _field(
    String key,
    TextEditingController controller,
    String label, {
    String? hint,
    int maxLines = 1,
    bool prompt = false,
    String? placeholder,
  }) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: MentionTextField(
        fieldKey: Key('agent-$key'),
        loadCandidates: prompt ? widget.loadCandidates : null,
        controller: controller,
        minLines: 1,
        maxLines: maxLines,
        autocorrect: false,
        onChanged: (_) => _changed(),
        decoration: InputDecoration(
          labelText: label,
          hintText: placeholder,
          helperText: hint,
          helperMaxLines: 3,
          errorText: problemOrNull(l10n, _problems[key]),
          errorMaxLines: 3,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final provider = _provider;
    final suggestions = modelSuggestions(_agent.capability, provider);
    return Scaffold(
      appBar: AppBar(
        title: Text(_agent.name.isEmpty ? l10n.agentNew : _agent.name),
        actions: [
          TextButton(
            key: const Key('agent-done'),
            onPressed: _done,
            child: Text(l10n.save),
          ),
          const SizedBox(width: 8),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          _field('name', _name, l10n.agentName),
          _field(
            'handle',
            _handle,
            l10n.teamHandle,
            hint: l10n.agentHandleHint,
          ),
          _field(
            'capability',
            _capability,
            l10n.agentCapability,
            hint: l10n.agentCapabilityHint,
          ),
          _field(
            'repositoryAliases',
            _repositories,
            l10n.agentRepositories,
            hint: l10n.agentRepositoriesHint,
          ),
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: DropdownButtonFormField<String?>(
              key: const Key('agent-provider'),
              initialValue: _agent.providerId,
              isExpanded: true,
              decoration: InputDecoration(labelText: l10n.agentProvider),
              items: [
                DropdownMenuItem(
                  value: null,
                  child: Text(l10n.agentProviderLogin),
                ),
                for (final choice in _providerChoices)
                  DropdownMenuItem(
                    value: choice.id,
                    child: Text(
                      '${choice.name} · ${choice.kind.cli}',
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (value) {
                final chosen = widget.providers
                    .where((candidate) => candidate.id == value)
                    .firstOrNull;
                _agent.providerId = value;
                if (chosen != null) {
                  // The provider decides the CLI, like in the web app.
                  _capability.text = chosen.kind.cli;
                }
                _changed();
              },
            ),
          ),
          _field(
            'model',
            _model,
            l10n.agentModel,
            hint: provider == null
                ? l10n.agentModelHint
                : l10n.agentModelHintProvider,
          ),
          if (suggestions.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final model in suggestions)
                    ChoiceChip(
                      label: Text(model),
                      selected: _model.text.trim() == model,
                      onSelected: (selected) {
                        _model.text = selected ? model : '';
                        _changed();
                      },
                    ),
                ],
              ),
            ),
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: EffortField(
              key: const Key('agent-effort'),
              value: _agent.effort,
              onChanged: (value) {
                _agent.effort = value;
                _changed();
              },
            ),
          ),
          _field(
            'rolePrompt',
            _role,
            l10n.agentRole,
            maxLines: 8,
            prompt: true,
          ),
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: DropdownButtonFormField<PermissionMode>(
              key: const Key('agent-permission'),
              initialValue: _agent.permissionMode,
              isExpanded: true,
              decoration: InputDecoration(
                labelText: l10n.agentPermission,
                helperText: permissionHelp(l10n, _agent.permissionMode),
                helperMaxLines: 4,
                errorText: problemOrNull(l10n, _problems['permissionMode']),
              ),
              items: [
                for (final mode in PermissionMode.values)
                  DropdownMenuItem(
                    value: mode,
                    child: Text(
                      permissionLabel(l10n, mode),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
              ],
              onChanged: (mode) {
                if (mode != null) {
                  _agent.permissionMode = mode;
                  _changed();
                }
              },
            ),
          ),
          if (_agent.permissionMode == PermissionMode.editAndRun)
            _field(
              'allowedCommands',
              _commands,
              l10n.agentCommands,
              hint: l10n.agentCommandsHint,
              maxLines: 6,
            ),
        ],
      ),
    );
  }
}
