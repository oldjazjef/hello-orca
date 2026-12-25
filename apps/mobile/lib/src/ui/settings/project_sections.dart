import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/models/runners.dart';
import 'package:orca_mobile/src/api/models/settings.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/files/file_tree.dart';
import 'package:orca_mobile/src/settings/team_draft.dart';
import 'package:orca_mobile/src/settings/validators.dart';
import 'package:orca_mobile/src/ui/mention_text_field.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// What every section of the project settings needs.
class ProjectSettingsContext {
  const ProjectSettingsContext({
    required this.api,
    required this.workspaceId,
    required this.project,
    required this.userId,
    required this.canAdmin,
  });

  final OrcaApiClient api;
  final String workspaceId;
  final Project project;
  final String? userId;

  /// Owner or admin of the workspace.
  final bool canAdmin;

  String get projectId => project.id;

  /// Remote work is off: the server refuses every change from the app.
  bool get readOnly => !project.remoteWorkAllowed;

  /// Changes that only owners and admins may make.
  bool get canManage => canAdmin && !readOnly;
}

/// Notes above a section: read-only project, or a setting only managers may change.
List<Widget> sectionNotes(
  AppLocalizations l10n,
  ProjectSettingsContext settings, {
  bool managersOnly = true,
}) => [
  if (settings.readOnly)
    SettingsNote(text: l10n.settingsReadOnly)
  else if (managersOnly && !settings.canAdmin)
    SettingsNote(text: l10n.settingsOnlyManagers),
];

// ------------------------------------------------------------------ General

/// Name and description of the project (owners and admins).
class GeneralScreen extends StatefulWidget {
  const GeneralScreen({
    required this.settings,
    required this.onChanged,
    super.key,
  });

  final ProjectSettingsContext settings;
  final ValueChanged<Project> onChanged;

  @override
  State<GeneralScreen> createState() => _GeneralScreenState();
}

class _GeneralScreenState extends State<GeneralScreen> {
  ProjectSettingsContext get _s => widget.settings;
  late final _name = TextEditingController(text: _s.project.name);
  late final _description = TextEditingController(text: _s.project.description);
  bool _busy = false;

  @override
  void dispose() {
    _name.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    final project = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => _s.api.updateProject(
        _s.workspaceId,
        _s.projectId,
        name: _name.text,
        description: _description.text,
      ),
      failure: l10n.saveFailed,
    );
    if (project != null && mounted) {
      widget.onChanged(project);
      Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.sectionGeneral)),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          ...sectionNotes(l10n, _s),
          TextField(
            key: const Key('project-name'),
            controller: _name,
            enabled: _s.canManage,
            maxLength: 100,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: l10n.newProjectName),
          ),
          const SizedBox(height: 8),
          TextField(
            key: const Key('project-description'),
            controller: _description,
            enabled: _s.canManage,
            maxLength: 2000,
            minLines: 2,
            maxLines: 5,
            decoration: InputDecoration(labelText: l10n.newProjectDescription),
          ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _busy || !_s.canManage || _name.text.trim().isEmpty
                ? null
                : _save,
            child: Text(l10n.save),
          ),
        ],
      ),
    );
  }
}

// ------------------------------------------------------------------ Repositories

class RepositoriesScreen extends StatefulWidget {
  const RepositoriesScreen({required this.settings, super.key});

  final ProjectSettingsContext settings;

  @override
  State<RepositoriesScreen> createState() => _RepositoriesScreenState();
}

class _RepositoriesScreenState extends State<RepositoriesScreen> {
  int _version = 0;
  final _alias = TextEditingController();
  final _url = TextEditingController();
  final _branch = TextEditingController(text: 'main');
  Map<String, FieldProblem> _problems = const {};
  bool _busy = false;

  ProjectSettingsContext get _s => widget.settings;

  @override
  void dispose() {
    _alias.dispose();
    _url.dispose();
    _branch.dispose();
    super.dispose();
  }

  Future<void> _add() async {
    final l10n = AppLocalizations.of(context);
    final problems = <String, FieldProblem>{
      'alias': ?checkAlias(_alias.text),
      'url': ?checkGitUrl(_url.text),
      'branch': ?checkBranch(_branch.text),
    };
    setState(() => _problems = problems);
    if (problems.isNotEmpty) {
      return;
    }
    final added = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => _s.api.addRepository(
        _s.workspaceId,
        _s.projectId,
        url: _url.text,
        alias: _alias.text,
        defaultBranch: _branch.text,
      ),
      failure: l10n.saveFailed,
    );
    if (added != null && mounted) {
      _alias.clear();
      _url.clear();
      _branch.text = 'main';
      setState(() => _version++);
    }
  }

  Future<void> _remove(Repository repository) async {
    final l10n = AppLocalizations.of(context);
    if (!await confirmAction(
      context,
      text: l10n.repositoryRemoveConfirm(repository.alias),
      confirmLabel: l10n.remove,
    )) {
      return;
    }
    try {
      await _s.api.removeRepository(
        _s.workspaceId,
        _s.projectId,
        repository.id,
      );
      setState(() => _version++);
    } on OrcaException catch (error) {
      if (mounted) {
        showSettingsError(context, error, l10n.saveFailed);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.sectionRepositories)),
      body: LoadedView<List<Repository>>(
        key: ValueKey(_version),
        load: () => _s.api.listRepositories(_s.workspaceId, _s.projectId),
        builder: (context, repositories, _) => ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
          children: [
            ...sectionNotes(l10n, _s),
            SettingsHint(l10n.sectionRepositoriesHint),
            if (repositories.isEmpty) Text(l10n.repositoriesEmpty),
            for (final repository in repositories)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: OrcaCard(
                  child: Row(
                    children: [
                      Icon(
                        Icons.source_outlined,
                        color: colors.mutedForeground,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              repository.alias,
                              style: const TextStyle(
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            Text(
                              repository.url,
                              style: TextStyle(
                                color: colors.mutedForeground,
                                fontSize: 13,
                              ),
                            ),
                            Text(
                              repository.defaultBranch,
                              style: TextStyle(
                                color: colors.mutedForeground,
                                fontSize: 12,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (_s.canManage)
                        IconButton(
                          tooltip: l10n.remove,
                          icon: const Icon(Icons.delete_outline),
                          onPressed: () => _remove(repository),
                        ),
                    ],
                  ),
                ),
              ),
            if (_s.canManage) ...[
              const SizedBox(height: 16),
              Text(
                l10n.repositoryAdd,
                style: Theme.of(context).textTheme.titleMedium,
              ),
              const SizedBox(height: 8),
              TextField(
                key: const Key('repository-alias'),
                controller: _alias,
                autocorrect: false,
                decoration: InputDecoration(
                  labelText: l10n.repositoryAlias,
                  helperText: l10n.repositoryAliasHint,
                  helperMaxLines: 3,
                  errorText: problemOrNull(l10n, _problems['alias']),
                  errorMaxLines: 3,
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('repository-url'),
                controller: _url,
                autocorrect: false,
                keyboardType: TextInputType.url,
                decoration: InputDecoration(
                  labelText: l10n.repositoryUrl,
                  helperText: l10n.repositoryUrlHint,
                  helperMaxLines: 3,
                  errorText: problemOrNull(l10n, _problems['url']),
                  errorMaxLines: 3,
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                key: const Key('repository-branch'),
                controller: _branch,
                autocorrect: false,
                decoration: InputDecoration(
                  labelText: l10n.repositoryBranch,
                  errorText: problemOrNull(l10n, _problems['branch']),
                ),
              ),
              const SizedBox(height: 16),
              FilledButton(
                key: const Key('repository-add'),
                onPressed: _busy ? null : _add,
                child: Text(l10n.repositoryAdd),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

// ------------------------------------------------------------------ Runner

String policyLabel(AppLocalizations l10n, RunnerPolicy policy) =>
    switch (policy) {
      RunnerPolicy.ownOnly => l10n.policyOwnOnly,
      RunnerPolicy.approval => l10n.policyApproval,
      RunnerPolicy.everyone => l10n.policyEveryone,
    };

String runnerStateLabel(AppLocalizations l10n, RunnerState state) =>
    switch (state) {
      RunnerState.starting => l10n.runnerStarting,
      RunnerState.running => l10n.runnerRunning,
      RunnerState.stopped => l10n.runnerStopped,
      RunnerState.failed => l10n.runnerFailed,
    };

bool _isActive(Runner runner) =>
    runner.state == RunnerState.starting || runner.state == RunnerState.running;

class RunnerScreen extends StatefulWidget {
  const RunnerScreen({required this.settings, super.key});

  final ProjectSettingsContext settings;

  @override
  State<RunnerScreen> createState() => _RunnerScreenState();
}

typedef _RunnerData = ({List<Runner> runners, List<HostSummary> hosts});

class _RunnerScreenState extends State<RunnerScreen> {
  int _version = 0;
  String? _hostId;
  bool _busy = false;

  ProjectSettingsContext get _s => widget.settings;

  Future<_RunnerData> _load() async {
    final runners = await _s.api.listRunners(_s.workspaceId, _s.projectId);
    final hosts = await _s.api.listHosts(_s.workspaceId);
    return (runners: runners, hosts: hosts);
  }

  Future<void> _do(Future<Object?> Function() action) async {
    final result = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      action,
      failure: AppLocalizations.of(context).saveFailed,
    );
    if (result != null && mounted) {
      setState(() => _version++);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.sectionRunner),
        actions: [
          IconButton(
            tooltip: l10n.refresh,
            icon: const Icon(Icons.refresh),
            onPressed: () => setState(() => _version++),
          ),
        ],
      ),
      body: LoadedView<_RunnerData>(
        key: ValueKey(_version),
        load: _load,
        builder: (context, data, _) {
          final startable = data.hosts
              .where((host) => host.startableBy(_s.userId))
              .toList();
          final hostId = startable.any((host) => host.id == _hostId)
              ? _hostId
              : startable.firstOrNull?.id;
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              ...sectionNotes(l10n, _s, managersOnly: false),
              SettingsHint(l10n.runnerIntro),
              if (data.runners.isEmpty) Text(l10n.runnerNone),
              for (final runner in data.runners)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: OrcaCard(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                runner.hostName,
                                style: const TextStyle(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                            Pill(
                              label: runnerStateLabel(l10n, runner.state),
                              tone: switch (runner.state) {
                                RunnerState.running => Tone.success,
                                RunnerState.starting => Tone.info,
                                RunnerState.failed => Tone.danger,
                                RunnerState.stopped => Tone.neutral,
                              },
                            ),
                          ],
                        ),
                        Text(
                          l10n.runnerOwner(runner.ownerName),
                          style: TextStyle(
                            color: colors.mutedForeground,
                            fontSize: 13,
                          ),
                        ),
                        if (runner.error case final error?)
                          Text(
                            error,
                            style: TextStyle(
                              color: colors.danger.foreground,
                              fontSize: 12,
                            ),
                          ),
                        const SizedBox(height: 8),
                        if (runner.ownerId == _s.userId && !_s.readOnly)
                          DropdownButtonFormField<RunnerPolicy>(
                            initialValue: runner.policy,
                            isExpanded: true,
                            decoration: InputDecoration(
                              labelText: l10n.runnerPolicy,
                            ),
                            items: [
                              for (final policy in RunnerPolicy.values)
                                DropdownMenuItem(
                                  value: policy,
                                  child: Text(policyLabel(l10n, policy)),
                                ),
                            ],
                            onChanged: _busy
                                ? null
                                : (policy) {
                                    if (policy != null &&
                                        policy != runner.policy) {
                                      fireAndForget(
                                        _do(
                                          () => _s.api.updateRunnerPolicy(
                                            _s.workspaceId,
                                            _s.projectId,
                                            runner.id,
                                            policy,
                                          ),
                                        ),
                                      );
                                    }
                                  },
                          )
                        else
                          Text(
                            '${l10n.runnerPolicy} ${policyLabel(l10n, runner.policy)}',
                            style: TextStyle(
                              color: colors.mutedForeground,
                              fontSize: 13,
                            ),
                          ),
                        if ((runner.ownerId == _s.userId || _s.canAdmin) &&
                            !_s.readOnly &&
                            _isActive(runner))
                          Align(
                            alignment: Alignment.centerRight,
                            child: TextButton(
                              onPressed: _busy
                                  ? null
                                  : () => _do(
                                      () => _s.api.stopRunner(
                                        _s.workspaceId,
                                        _s.projectId,
                                        runner.id,
                                      ),
                                    ),
                              child: Text(l10n.runnerStop),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              if (!_s.readOnly) ...[
                const SizedBox(height: 16),
                Text(
                  l10n.runnerStart,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                if (startable.isEmpty)
                  Text(
                    l10n.runnerNoHost,
                    style: TextStyle(color: colors.mutedForeground),
                  )
                else ...[
                  DropdownButtonFormField<String>(
                    initialValue: hostId,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Host'),
                    items: [
                      for (final host in startable)
                        DropdownMenuItem(
                          value: host.id,
                          child: Text(
                            l10n.hostSlots(
                              host.name,
                              host.activeRunners,
                              host.maxRunners,
                            ),
                          ),
                        ),
                    ],
                    onChanged: (value) => setState(() => _hostId = value),
                  ),
                  const SizedBox(height: 12),
                  FilledButton(
                    onPressed: _busy || hostId == null
                        ? null
                        : () => _do(
                            () => _s.api.startRunner(
                              _s.workspaceId,
                              _s.projectId,
                              hostId,
                            ),
                          ),
                    child: Text(l10n.runnerStart),
                  ),
                ],
              ],
            ],
          );
        },
      ),
    );
  }
}

// ------------------------------------------------------------------ Merge

class MergeScreen extends StatefulWidget {
  const MergeScreen({required this.settings, super.key});

  final ProjectSettingsContext settings;

  @override
  State<MergeScreen> createState() => _MergeScreenState();
}

class _MergeScreenState extends State<MergeScreen> {
  ProjectSettingsContext get _s => widget.settings;
  MergeSettings? _current;
  final _order = TextEditingController();
  FieldProblem? _orderProblem;
  bool _duplicate = false;
  bool _busy = false;

  @override
  void dispose() {
    _order.dispose();
    super.dispose();
  }

  Future<MergeSettings> _load() async {
    final settings = await _s.api.getMergeSettings(
      _s.workspaceId,
      _s.projectId,
    );
    _current = settings;
    _order.text = settings.mergeOrder.join(', ');
    return settings;
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    final current = _current;
    if (current == null) {
      return;
    }
    final order = parseAliasList(_order.text);
    setState(() {
      _orderProblem = checkAliasList(_order.text);
      _duplicate = order.toSet().length != order.length;
    });
    if (_orderProblem != null || _duplicate) {
      return;
    }
    final saved = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => _s.api.updateMergeSettings(
        _s.workspaceId,
        _s.projectId,
        MergeSettings(
          mergeOrder: order,
          mergeMethod: current.mergeMethod,
          membersMayMerge: current.membersMayMerge,
          autoMerge: current.autoMerge,
        ),
      ),
      failure: l10n.saveFailed,
    );
    if (saved != null && mounted) {
      setState(() => _current = saved);
      showSettingsInfo(context, l10n.saved);
    }
  }

  void _update(MergeSettings Function(MergeSettings current) change) {
    final current = _current;
    if (current != null) {
      setState(() => _current = change(current));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final editable = _s.canManage;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.sectionMerge),
        actions: [
          if (editable)
            TextButton(
              key: const Key('merge-save'),
              onPressed: _busy ? null : _save,
              child: Text(l10n.save),
            ),
          const SizedBox(width: 8),
        ],
      ),
      body: LoadedView<MergeSettings>(
        load: _load,
        builder: (context, _, _) {
          final current = _current!;
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              ...sectionNotes(l10n, _s),
              TextField(
                controller: _order,
                enabled: editable,
                autocorrect: false,
                decoration: InputDecoration(
                  labelText: l10n.mergeOrder,
                  helperText: l10n.mergeOrderHint,
                  helperMaxLines: 3,
                  errorText: _duplicate
                      ? l10n.mergeDuplicate
                      : problemOrNull(l10n, _orderProblem),
                  errorMaxLines: 3,
                ),
              ),
              const SizedBox(height: 16),
              DropdownButtonFormField<MergeMethod>(
                initialValue: current.mergeMethod,
                decoration: InputDecoration(labelText: l10n.mergeMethod),
                items: [
                  for (final method in MergeMethod.values)
                    DropdownMenuItem(value: method, child: Text(method.wire)),
                ],
                onChanged: editable
                    ? (method) => _update(
                        (settings) => MergeSettings(
                          mergeOrder: settings.mergeOrder,
                          mergeMethod: method ?? settings.mergeMethod,
                          membersMayMerge: settings.membersMayMerge,
                          autoMerge: settings.autoMerge,
                        ),
                      )
                    : null,
              ),
              const SizedBox(height: 8),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: current.membersMayMerge,
                title: Text(l10n.mergeMembersMayMerge),
                onChanged: editable
                    ? (value) => _update(
                        (settings) => MergeSettings(
                          mergeOrder: settings.mergeOrder,
                          mergeMethod: settings.mergeMethod,
                          membersMayMerge: value,
                          autoMerge: settings.autoMerge,
                        ),
                      )
                    : null,
              ),
              SwitchListTile(
                key: const Key('merge-auto'),
                contentPadding: EdgeInsets.zero,
                value: current.autoMerge,
                title: Text(l10n.mergeAuto),
                subtitle: Text(l10n.mergeAutoHint),
                onChanged: editable
                    ? (value) => _update(
                        (settings) => MergeSettings(
                          mergeOrder: settings.mergeOrder,
                          mergeMethod: settings.mergeMethod,
                          membersMayMerge: settings.membersMayMerge,
                          autoMerge: value,
                        ),
                      )
                    : null,
              ),
            ],
          );
        },
      ),
    );
  }
}

// ------------------------------------------------------------------ Coordinator

class CoordinatorScreen extends StatefulWidget {
  const CoordinatorScreen({required this.settings, super.key});

  final ProjectSettingsContext settings;

  @override
  State<CoordinatorScreen> createState() => _CoordinatorScreenState();
}

typedef _CoordinatorData = ({
  CoordinatorSettings settings,
  List<ModelProviderSummary> providers,
});

class _CoordinatorScreenState extends State<CoordinatorScreen> {
  ProjectSettingsContext get _s => widget.settings;
  final _parallel = TextEditingController();
  final _model = TextEditingController();
  final _prompt = TextEditingController();
  bool _approval = true;
  String? _providerId;
  String? _effort;
  String _capability = 'claude';
  FieldProblem? _parallelProblem;
  FieldProblem? _modelProblem;
  FieldProblem? _promptProblem;
  bool _busy = false;

  @override
  void dispose() {
    _parallel.dispose();
    _model.dispose();
    _prompt.dispose();
    super.dispose();
  }

  Future<_CoordinatorData> _load() async {
    final settings = await _s.api.getCoordinatorSettings(
      _s.workspaceId,
      _s.projectId,
    );
    List<ModelProviderSummary> providers;
    try {
      providers = await _s.api.listModelProviders(_s.workspaceId);
    } on OrcaException {
      providers = const [];
    }
    _approval = settings.planApprovalRequired;
    _parallel.text = '${settings.maxParallelJobs}';
    _model.text = settings.model ?? '';
    _prompt.text = settings.prompt;
    _providerId = settings.providerId;
    _effort = settings.effort;
    _capability = settings.capability;
    return (settings: settings, providers: providers);
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    final parallel = int.tryParse(_parallel.text.trim());
    setState(() {
      _parallelProblem = parallel == null || parallel < 1 || parallel > 8
          ? FieldProblem.number
          : null;
      _modelProblem = checkModel(_model.text);
      _promptProblem = checkText(_prompt.text, 30000);
    });
    if (parallel == null ||
        _parallelProblem != null ||
        _modelProblem != null ||
        _promptProblem != null) {
      return;
    }
    final saved = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => _s.api.updateCoordinatorSettings(
        _s.workspaceId,
        _s.projectId,
        planApprovalRequired: _approval,
        maxParallelJobs: parallel,
        prompt: _prompt.text,
        model: _model.text,
        effort: _effort,
        providerId: _providerId,
      ),
      failure: l10n.saveFailed,
    );
    if (saved != null && mounted) {
      showSettingsInfo(context, l10n.saved);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final editable = _s.canManage;
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.sectionCoordinator),
        actions: [
          if (editable)
            TextButton(
              key: const Key('coordinator-save'),
              onPressed: _busy ? null : _save,
              child: Text(l10n.save),
            ),
          const SizedBox(width: 8),
        ],
      ),
      body: LoadedView<_CoordinatorData>(
        load: _load,
        builder: (context, data, _) {
          final provider = data.providers
              .where((candidate) => candidate.id == _providerId)
              .firstOrNull;
          final suggestions = modelSuggestions(_capability, provider);
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              ...sectionNotes(l10n, _s),
              SettingsHint(l10n.coordinatorIntro(data.settings.handle)),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _approval,
                title: Text(l10n.coordinatorPlanApproval),
                onChanged: editable
                    ? (value) => setState(() => _approval = value)
                    : null,
              ),
              TextField(
                controller: _parallel,
                enabled: editable,
                keyboardType: TextInputType.number,
                decoration: InputDecoration(
                  labelText: l10n.coordinatorParallel,
                  errorText: problemOrNull(l10n, _parallelProblem),
                ),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String?>(
                initialValue: _providerId,
                isExpanded: true,
                decoration: InputDecoration(labelText: l10n.agentProvider),
                items: [
                  DropdownMenuItem(
                    value: null,
                    child: Text(l10n.agentProviderLogin),
                  ),
                  for (final choice in data.providers)
                    DropdownMenuItem(
                      value: choice.id,
                      child: Text('${choice.name} · ${choice.kind.cli}'),
                    ),
                ],
                onChanged: editable
                    ? (value) => setState(() => _providerId = value)
                    : null,
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _model,
                enabled: editable,
                autocorrect: false,
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  labelText: l10n.agentModel,
                  helperText: provider == null
                      ? l10n.agentModelHint
                      : l10n.agentModelHintProvider,
                  helperMaxLines: 3,
                  errorText: problemOrNull(l10n, _modelProblem),
                ),
              ),
              if (editable && suggestions.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: [
                      for (final model in suggestions)
                        ChoiceChip(
                          label: Text(model),
                          selected: _model.text.trim() == model,
                          onSelected: (selected) => setState(
                            () => _model.text = selected ? model : '',
                          ),
                        ),
                    ],
                  ),
                ),
              const SizedBox(height: 12),
              EffortField(
                key: const Key('coordinator-effort'),
                value: _effort,
                onChanged: editable
                    ? (value) => setState(() => _effort = value)
                    : null,
              ),
              const SizedBox(height: 12),
              MentionTextField(
                fieldKey: const Key('coordinator-prompt'),
                loadCandidates: () => _s.api.contextMentionCandidates(
                  _s.workspaceId,
                  _s.projectId,
                ),
                controller: _prompt,
                enabled: editable,
                minLines: 6,
                maxLines: 20,
                decoration: InputDecoration(
                  labelText: l10n.coordinatorPrompt,
                  helperText: l10n.coordinatorPromptHint,
                  helperMaxLines: 3,
                  alignLabelWithHint: true,
                  errorText: problemOrNull(l10n, _promptProblem),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

// ------------------------------------------------------------------ Storage

class StorageScreen extends StatefulWidget {
  const StorageScreen({required this.settings, super.key});

  final ProjectSettingsContext settings;

  @override
  State<StorageScreen> createState() => _StorageScreenState();
}

const int _megabyte = 1024 * 1024;

class _StorageScreenState extends State<StorageScreen> {
  ProjectSettingsContext get _s => widget.settings;
  final _limit = TextEditingController();
  FilesQuota? _quota;
  FieldProblem? _problem;
  bool _busy = false;

  @override
  void dispose() {
    _limit.dispose();
    super.dispose();
  }

  Future<FilesQuota> _load() async {
    final quota = await _s.api.getFilesQuota(_s.workspaceId, _s.projectId);
    _apply(quota);
    return quota;
  }

  void _apply(FilesQuota quota) {
    _quota = quota;
    _limit.text = '${(quota.quotaBytes / _megabyte).round()}';
  }

  Future<void> _save({required bool useDefault}) async {
    final l10n = AppLocalizations.of(context);
    final megabytes = int.tryParse(_limit.text.trim());
    if (!useDefault) {
      setState(() {
        _problem = megabytes == null || megabytes < 1
            ? FieldProblem.number
            : null;
      });
      if (_problem != null || megabytes == null) {
        return;
      }
    }
    final saved = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => _s.api.setFilesQuota(
        _s.workspaceId,
        _s.projectId,
        useDefault ? null : megabytes! * _megabyte,
      ),
      failure: l10n.saveFailed,
    );
    if (saved != null && mounted) {
      setState(() => _apply(saved));
      showSettingsInfo(context, l10n.saved);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final editable = _s.canManage;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.sectionStorage)),
      body: LoadedView<FilesQuota>(
        load: _load,
        builder: (context, _, _) {
          final quota = _quota!;
          final share = quota.quotaBytes == 0
              ? 0.0
              : (quota.usedBytes / quota.quotaBytes).clamp(0.0, 1.0);
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
            children: [
              ...sectionNotes(l10n, _s),
              Text(
                l10n.storageUsage(
                  formatBytes(quota.usedBytes),
                  formatBytes(quota.quotaBytes),
                ),
                style: Theme.of(context).textTheme.titleMedium,
              ),
              const SizedBox(height: 8),
              LinearProgressIndicator(value: share),
              const SizedBox(height: 8),
              Text(
                quota.isCustom
                    ? l10n.storageCustom
                    : l10n.storageDefault(formatBytes(quota.defaultQuotaBytes)),
              ),
              const SizedBox(height: 16),
              TextField(
                controller: _limit,
                enabled: editable,
                keyboardType: TextInputType.number,
                decoration: InputDecoration(
                  labelText: l10n.storageLimitMb,
                  errorText: problemOrNull(l10n, _problem),
                ),
              ),
              if (editable) ...[
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: _busy ? null : () => _save(useDefault: false),
                  child: Text(l10n.save),
                ),
                if (quota.isCustom)
                  TextButton(
                    onPressed: _busy ? null : () => _save(useDefault: true),
                    child: Text(l10n.storageUseDefault),
                  ),
              ],
            ],
          );
        },
      ),
    );
  }
}

// ------------------------------------------------------------------ Remote work

/// Remote work can only be turned off from the app: once off, the server refuses every change from the app,
/// including turning it back on.
class RemoteWorkScreen extends StatefulWidget {
  const RemoteWorkScreen({
    required this.settings,
    required this.onChanged,
    super.key,
  });

  final ProjectSettingsContext settings;
  final ValueChanged<Project> onChanged;

  @override
  State<RemoteWorkScreen> createState() => _RemoteWorkScreenState();
}

class _RemoteWorkScreenState extends State<RemoteWorkScreen> {
  ProjectSettingsContext get _s => widget.settings;
  bool _busy = false;

  Future<void> _turnOff() async {
    final l10n = AppLocalizations.of(context);
    if (!await confirmAction(
      context,
      text: l10n.remoteOffWarning,
      confirmLabel: l10n.remoteTurnOff,
    )) {
      return;
    }
    if (!mounted) {
      return;
    }
    final project = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () => _s.api.setRemoteWork(_s.workspaceId, _s.projectId, allowed: false),
      failure: l10n.saveFailed,
    );
    if (project != null && mounted) {
      widget.onChanged(project);
      Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final allowed = !_s.readOnly;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.sectionRemote)),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          ...sectionNotes(l10n, _s),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: allowed,
            title: Text(l10n.remoteAllow),
            onChanged: _s.canManage && !_busy
                ? (value) {
                    if (!value) {
                      fireAndForget(_turnOff());
                    }
                  }
                : null,
          ),
          SettingsHint(l10n.remoteOffWarning),
        ],
      ),
    );
  }
}

// ------------------------------------------------------------------ Delete

class DeleteProjectScreen extends StatefulWidget {
  const DeleteProjectScreen({
    required this.settings,
    required this.onDeleted,
    super.key,
  });

  final ProjectSettingsContext settings;
  final VoidCallback onDeleted;

  @override
  State<DeleteProjectScreen> createState() => _DeleteProjectScreenState();
}

class _DeleteProjectScreenState extends State<DeleteProjectScreen> {
  ProjectSettingsContext get _s => widget.settings;
  final _confirm = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _confirm.dispose();
    super.dispose();
  }

  bool get _matches => _confirm.text.trim() == _s.project.name.trim();

  Future<void> _delete() async {
    final l10n = AppLocalizations.of(context);
    final done = await runBusy(
      this,
      (busy) => setState(() => _busy = busy),
      () async {
        await _s.api.deleteProject(
          _s.workspaceId,
          _s.projectId,
          confirmName: _confirm.text,
        );
        return true;
      },
      failure: l10n.saveFailed,
    );
    if ((done ?? false) && mounted) {
      showSettingsInfo(context, l10n.deleteDone(_s.project.name));
      widget.onDeleted();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.sectionDelete)),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
        children: [
          ...sectionNotes(l10n, _s),
          Text(l10n.deleteText),
          const SizedBox(height: 8),
          Text(
            l10n.deleteIrreversible,
            style: TextStyle(
              color: colors.danger.foreground,
              fontWeight: FontWeight.w600,
            ),
          ),
          if (_s.canManage) ...[
            const SizedBox(height: 16),
            TextField(
              key: const Key('delete-confirm'),
              controller: _confirm,
              autocorrect: false,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                labelText: l10n.deleteConfirmLabel,
                hintText: _s.project.name,
              ),
            ),
            const SizedBox(height: 16),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: colors.danger.foreground,
              ),
              onPressed: _busy || !_matches ? null : _delete,
              child: Text(l10n.deleteConfirm),
            ),
          ],
        ],
      ),
    );
  }
}
