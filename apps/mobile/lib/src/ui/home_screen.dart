import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/ui/access_tokens_screen.dart';
import 'package:orca_mobile/src/api/models/activity.dart';
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/notifications/notification_controller.dart';
import 'package:orca_mobile/src/notifications/notification_target.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/instance_sheet.dart';
import 'package:orca_mobile/src/ui/language_sheet.dart';
import 'package:orca_mobile/src/ui/notification_settings_screen.dart';
import 'package:orca_mobile/src/ui/project_chat_screen.dart';
import 'package:orca_mobile/src/ui/settings/create_project_sheet.dart';
import 'package:orca_mobile/src/ui/settings/teams_screens.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/update_banner.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Overview after sign-in: workspace (FR-MOB-03) and its projects (FR-MOB-04), like the home page of the web app.
/// Like the web app, new projects and the workspace's team templates start here (FR-MOB-09).
class HomeScreen extends StatefulWidget {
  const HomeScreen({required this.state, this.notifications, super.key});

  final AppState state;

  /// Settings of the notifications; `null` hides the menu entry (tests, builds without notifications).
  final NotificationController? notifications;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

/// Workspaces and the projects of the selected workspace.
typedef _Overview = ({
  List<WorkspaceSummary> workspaces,
  WorkspaceSummary? workspace,
  List<Project> projects,
});

/// How often the overview asks what is going on in the projects while it is shown.
const _activityInterval = Duration(seconds: 20);

class _HomeScreenState extends State<HomeScreen> {
  String? _workspaceId;
  late Future<_Overview> _overview = _load();

  /// Per project: waits for the person and/or running, like the web overview.
  Map<String, ProjectActivity> _activity = const {};
  Timer? _activityTimer;

  OrcaApiClient get _api => widget.state.api!;

  @override
  void initState() {
    super.initState();
    widget.state.pendingTarget.addListener(_openPendingTarget);
    // A target set while this screen was not there yet (switching the server, cold start).
    WidgetsBinding.instance.addPostFrameCallback((_) => _openPendingTarget());
    _activityTimer = Timer.periodic(
      _activityInterval,
      (_) => unawaited(_loadActivity()),
    );
  }

  @override
  void dispose() {
    _activityTimer?.cancel();
    widget.state.pendingTarget.removeListener(_openPendingTarget);
    super.dispose();
  }

  /// Opens the chat of a tapped notification above the overview.
  void _openPendingTarget() {
    final target = widget.state.pendingTarget.value;
    if (target == null || !mounted) {
      return;
    }
    widget.state.pendingTarget.value = null;
    unawaited(_openTarget(target));
  }

  Future<void> _openTarget(NotificationTarget target) async {
    try {
      final project = (await _api.listProjects(target.workspaceId))
          .where((candidate) => candidate.id == target.projectId)
          .firstOrNull;
      if (project == null || !mounted) {
        return;
      }
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => ProjectChatScreen(
            state: widget.state,
            workspaceId: target.workspaceId,
            project: project,
            initialChatId: target.chatId,
          ),
        ),
      );
    } on OrcaException {
      // The overview stays; the person can open the project by hand.
    }
  }

  Future<_Overview> _load() async {
    final workspaces = await _api.listWorkspaces();
    if (workspaces.isEmpty) {
      return (
        workspaces: workspaces,
        workspace: null,
        projects: const <Project>[],
      );
    }
    final workspace = workspaces.firstWhere(
      (candidate) => candidate.id == _workspaceId,
      orElse: () => workspaces.first,
    );
    _workspaceId = workspace.id;
    final projects = await _api.listProjects(workspace.id);
    await _loadActivity();
    return (workspaces: workspaces, workspace: workspace, projects: projects);
  }

  /// Refreshes the status of the projects; without it only the marks are missing.
  Future<void> _loadActivity() async {
    final workspaceId = _workspaceId;
    if (workspaceId == null) {
      return;
    }
    try {
      final activity = projectActivities(await _api.chatActivity(workspaceId));
      if (mounted && workspaceId == _workspaceId) {
        setState(() => _activity = activity);
      }
    } on OrcaException {
      // The next round tries again.
    }
  }

  void _reload() => setState(() => _overview = _load());

  Future<void> _pickWorkspace(List<WorkspaceSummary> workspaces) async {
    final l10n = AppLocalizations.of(context);
    final picked = await showModalBottomSheet<String>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(title: Text(l10n.chooseWorkspace)),
            for (final workspace in workspaces)
              ListTile(
                leading: Icon(
                  workspace.id == _workspaceId
                      ? Icons.check_circle
                      : Icons.workspaces_outline,
                ),
                title: Text(workspace.name),
                subtitle: Text(roleLabel(l10n, workspace.role)),
                onTap: () => Navigator.of(sheetContext).pop(workspace.id),
              ),
          ],
        ),
      ),
    );
    if (picked != null && picked != _workspaceId) {
      _workspaceId = picked;
      _reload();
    }
  }

  Future<void> _openProject(WorkspaceSummary workspace, Project project) async {
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => ProjectChatScreen(
          state: widget.state,
          workspaceId: workspace.id,
          project: project,
          canAdmin: _canAdmin(workspace),
        ),
      ),
    );
    if ((changed ?? false) && mounted) {
      _reload();
    } else {
      unawaited(_loadActivity());
    }
  }

  bool _canAdmin(WorkspaceSummary workspace) =>
      workspace.role == WorkspaceRole.owner ||
      workspace.role == WorkspaceRole.admin;

  Future<void> _createProject(WorkspaceSummary workspace) async {
    final project = await showCreateProjectSheet(
      context,
      api: _api,
      workspaceId: workspace.id,
    );
    if (project != null && mounted) {
      _reload();
      await _openProject(workspace, project);
    }
  }

  void _openTemplates(WorkspaceSummary workspace) {
    unawaited(
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => TeamTemplatesScreen(
            api: _api,
            workspaceId: workspace.id,
            canManage: _canAdmin(workspace),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(
        title: BrandTitle(title: l10n.appTitle),
        actions: [
          PopupMenuButton<String>(
            tooltip: l10n.menuTooltip,
            icon: Avatar(name: widget.state.user?.displayName ?? '?', size: 32),
            onSelected: (choice) async {
              if (choice == 'instance') {
                await showInstanceSheet(context, widget.state);
              } else if (choice == 'language') {
                await showLanguageSheet(context, widget.state);
              } else if (choice == 'notifications') {
                await Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => NotificationSettingsScreen(
                      state: widget.state,
                      controller: widget.notifications!,
                    ),
                  ),
                );
              } else if (choice == 'tokens') {
                await Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => AccessTokensScreen(api: _api),
                  ),
                );
              } else if (choice == 'logout') {
                await widget.state.signOut();
              }
            },
            itemBuilder: (context) => [
              if (widget.state.user case final user?)
                PopupMenuItem<String>(
                  enabled: false,
                  child: ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(user.displayName),
                    subtitle: Text(user.email),
                  ),
                ),
              PopupMenuItem(value: 'instance', child: Text(l10n.switchServer)),
              PopupMenuItem(value: 'language', child: Text(l10n.language)),
              if (widget.notifications?.supported ?? false)
                PopupMenuItem(
                  value: 'notifications',
                  child: Text(l10n.notifyMenuItem),
                ),
              PopupMenuItem(value: 'tokens', child: Text(l10n.accessTokens)),
              PopupMenuItem(value: 'logout', child: Text(l10n.signOut)),
            ],
          ),
          const SizedBox(width: 8),
        ],
      ),
      body: FutureBuilder<_Overview>(
        future: _overview,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          final error = snapshot.error;
          final overview = snapshot.data;
          if (error != null || overview == null) {
            return ErrorRetry(
              message: error is OrcaException
                  ? localizedErrorText(l10n, error)
                  : l10n.overviewLoadFailed,
              onRetry: _reload,
            );
          }
          final workspace = overview.workspace;
          return RefreshIndicator(
            onRefresh: () async {
              _reload();
              await _overview;
            },
            child: ListView(
              padding: const EdgeInsets.fromLTRB(20, 20, 20, 32),
              children: [
                // The demo mode reaches no network, also not for the update check.
                if (widget.state.updateChecker case final checker?
                    when !widget.state.isDemo)
                  UpdateBanner(checker: checker),
                ...workspace == null
                    ? [
                        _Greeting(name: widget.state.user?.displayName),
                        const SizedBox(height: 16),
                        Text(l10n.noWorkspace),
                      ]
                    : [
                        _WorkspaceLabel(
                          workspace: workspace,
                          onTap: overview.workspaces.length > 1
                              ? () => _pickWorkspace(overview.workspaces)
                              : null,
                        ),
                        const SizedBox(height: 4),
                        _Greeting(name: widget.state.user?.displayName),
                        const SizedBox(height: 4),
                        Text(
                          l10n.yourRole(roleLabel(l10n, workspace.role)),
                          style: TextStyle(
                            color: OrcaColors.of(context).mutedForeground,
                          ),
                        ),
                        const SizedBox(height: 28),
                        Text(
                          l10n.projectsTitle,
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                        const SizedBox(height: 12),
                        if (overview.projects.isEmpty) Text(l10n.noProjects),
                        for (final project in overview.projects)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 12),
                            child: ProjectCard(
                              project: project,
                              activity: _activity[project.id],
                              onTap: () =>
                                  unawaited(_openProject(workspace, project)),
                            ),
                          ),
                        if (!widget.state.isDemo) ...[
                          const SizedBox(height: 4),
                          OutlinedButton.icon(
                            key: const Key('new-project'),
                            onPressed: () =>
                                unawaited(_createProject(workspace)),
                            icon: const Icon(Icons.add),
                            label: Text(l10n.newProject),
                          ),
                          const SizedBox(height: 8),
                          OutlinedButton.icon(
                            key: const Key('team-templates'),
                            onPressed: () => _openTemplates(workspace),
                            icon: const Icon(Icons.groups_outlined),
                            label: Text(l10n.sectionTemplates),
                          ),
                        ],
                      ],
              ],
            ),
          );
        },
      ),
    );
  }
}

String roleLabel(AppLocalizations l10n, WorkspaceRole role) => switch (role) {
  WorkspaceRole.owner => l10n.roleOwner,
  WorkspaceRole.admin => l10n.roleAdmin,
  WorkspaceRole.member => l10n.roleMember,
};

/// Greeting depending on the time of day, like the home page of the web app.
String greetingFor(AppLocalizations l10n, DateTime now) {
  final hour = now.hour;
  if (hour < 11) {
    return l10n.greetingMorning;
  }
  if (hour < 18) {
    return l10n.greetingDay;
  }
  return l10n.greetingEvening;
}

class _Greeting extends StatelessWidget {
  const _Greeting({required this.name});

  final String? name;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final first = name?.split(' ').first;
    final greeting = greetingFor(l10n, DateTime.now());
    return Text(
      first == null || first.isEmpty
          ? greeting
          : l10n.greetingWithName(greeting, first),
      style: Theme.of(context).textTheme.headlineMedium,
    );
  }
}

class _WorkspaceLabel extends StatelessWidget {
  const _WorkspaceLabel({required this.workspace, this.onTap});

  final WorkspaceSummary workspace;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final colors = OrcaColors.of(context);
    final style = Theme.of(context).textTheme.labelLarge
        ?.copyWith(color: colors.mutedForeground, fontWeight: FontWeight.w600);
    return Align(
      alignment: Alignment.centerLeft,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(workspace.name, style: style),
            if (onTap != null)
              Icon(Icons.unfold_more, size: 16, color: colors.mutedForeground),
          ],
        ),
      ),
    );
  }
}

/// Card of a project: “# name”, description and creation date.
class ProjectCard extends StatelessWidget {
  const ProjectCard({
    required this.project,
    required this.onTap,
    this.activity,
    super.key,
  });

  final Project project;
  final VoidCallback onTap;

  /// What is going on in the project; `null` = nothing.
  final ProjectActivity? activity;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final textTheme = Theme.of(context).textTheme;
    return OrcaCard(
      onTap: onTap,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                '#',
                style: textTheme.titleMedium?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  project.name,
                  style: textTheme.titleMedium,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              Icon(Icons.chevron_right, color: colors.mutedForeground),
            ],
          ),
          if (project.description.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              project.description,
              style: TextStyle(color: colors.mutedForeground),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
          ],
          const SizedBox(height: 10),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              if (activity case final activity? when activity.needsInput)
                Pill(
                  key: const Key('project-needs-input'),
                  label: l10n.projectNeedsInput(
                    activity.reasons
                        .map((reason) => reasonLabel(l10n, reason))
                        .join(', '),
                  ),
                  tone: Tone.warning,
                  leading: const _AttentionDot(),
                ),
              if (activity?.working ?? false)
                Pill(
                  key: const Key('project-working'),
                  label: l10n.projectWorking,
                  tone: Tone.info,
                  leading: SizedBox.square(
                    dimension: 10,
                    child: CircularProgressIndicator(
                      strokeWidth: 1.6,
                      color: colors.tone(Tone.info).foreground,
                    ),
                  ),
                ),
              Pill(
                label: l10n.createdOn(
                  dateLabel(project.createdAt, l10n.localeName),
                ),
              ),
              if (!project.remoteWorkAllowed)
                Pill(
                  key: const Key('project-read-only'),
                  label: l10n.readOnlyPill,
                  tone: Tone.warning,
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// Short name of a reason for the project card.
String reasonLabel(AppLocalizations l10n, AttentionReason reason) =>
    switch (reason) {
      AttentionReason.question => l10n.reasonQuestion,
      AttentionReason.login => l10n.reasonLogin,
      AttentionReason.plan => l10n.reasonPlan,
      AttentionReason.approval => l10n.reasonApproval,
      AttentionReason.conflict => l10n.reasonConflict,
      AttentionReason.knowledge => l10n.reasonKnowledge,
    };

/// Yellow dot as in the sidebar of the web app: your input is needed.
class _AttentionDot extends StatelessWidget {
  const _AttentionDot();

  @override
  Widget build(BuildContext context) =>
      const StatusDot(color: Color(0xFFF2C14E));
}
