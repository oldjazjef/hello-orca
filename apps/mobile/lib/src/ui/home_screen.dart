import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/instance_sheet.dart';
import 'package:orca_mobile/src/ui/project_chat_screen.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Übersicht nach der Anmeldung: Workspace (FR-MOB-03) und seine Projekte (FR-MOB-04), wie die Startseite der
/// Webapp. Verwaltung bleibt der Webapp vorbehalten (FR-MOB-09).
class HomeScreen extends StatefulWidget {
  const HomeScreen({required this.state, super.key});

  final AppState state;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

/// Workspaces und Projekte des gewählten Workspaces.
typedef _Overview = ({
  List<WorkspaceSummary> workspaces,
  WorkspaceSummary? workspace,
  List<Project> projects,
});

class _HomeScreenState extends State<HomeScreen> {
  String? _workspaceId;
  late Future<_Overview> _overview = _load();

  OrcaApiClient get _api => widget.state.api!;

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
    return (
      workspaces: workspaces,
      workspace: workspace,
      projects: await _api.listProjects(workspace.id),
    );
  }

  void _reload() => setState(() => _overview = _load());

  Future<void> _pickWorkspace(List<WorkspaceSummary> workspaces) async {
    final picked = await showModalBottomSheet<String>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const ListTile(title: Text('Workspace wählen')),
            for (final workspace in workspaces)
              ListTile(
                leading: Icon(
                  workspace.id == _workspaceId
                      ? Icons.check_circle
                      : Icons.workspaces_outline,
                ),
                title: Text(workspace.name),
                subtitle: Text(roleLabel(workspace.role)),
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

  void _openProject(WorkspaceSummary workspace, Project project) {
    unawaited(
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => ProjectChatScreen(
            state: widget.state,
            workspaceId: workspace.id,
            project: project,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const BrandTitle(title: 'hello-orca'),
        actions: [
          PopupMenuButton<String>(
            tooltip: 'Menü',
            icon: Avatar(name: widget.state.user?.displayName ?? '?', size: 32),
            onSelected: (choice) async {
              if (choice == 'instance') {
                await showInstanceSheet(context, widget.state);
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
              const PopupMenuItem(
                value: 'instance',
                child: Text('Server wechseln'),
              ),
              const PopupMenuItem(value: 'logout', child: Text('Abmelden')),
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
                  ? error.message
                  : 'Die Übersicht konnte nicht geladen werden.',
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
              children: workspace == null
                  ? [
                      _Greeting(name: widget.state.user?.displayName),
                      const SizedBox(height: 16),
                      const Text(
                        'Du bist noch in keinem Workspace. Lass dich in der Weboberfläche einladen.',
                      ),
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
                        'Deine Rolle: ${roleLabel(workspace.role)}',
                        style: TextStyle(
                          color: OrcaColors.of(context).mutedForeground,
                        ),
                      ),
                      const SizedBox(height: 28),
                      Text(
                        'Projekte',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      const SizedBox(height: 12),
                      if (overview.projects.isEmpty)
                        const Text(
                          'Keine Projekte in diesem Workspace. Projekte legst du in der Weboberfläche an.',
                        ),
                      for (final project in overview.projects)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 12),
                          child: ProjectCard(
                            project: project,
                            onTap: () => _openProject(workspace, project),
                          ),
                        ),
                    ],
            ),
          );
        },
      ),
    );
  }
}

String roleLabel(WorkspaceRole role) => switch (role) {
  WorkspaceRole.owner => 'Eigentümer',
  WorkspaceRole.admin => 'Administration',
  WorkspaceRole.member => 'Mitglied',
};

/// Begrüssung je nach Tageszeit, wie die Startseite der Webapp.
String greetingFor(DateTime now) {
  final hour = now.hour;
  if (hour < 11) {
    return 'Guten Morgen';
  }
  if (hour < 18) {
    return 'Guten Tag';
  }
  return 'Guten Abend';
}

class _Greeting extends StatelessWidget {
  const _Greeting({required this.name});

  final String? name;

  @override
  Widget build(BuildContext context) {
    final first = name?.split(' ').first;
    final greeting = greetingFor(DateTime.now());
    return Text(
      first == null || first.isEmpty ? greeting : '$greeting, $first',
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

/// Karte eines Projekts: «# Name», Beschreibung und Erstellungsdatum.
class ProjectCard extends StatelessWidget {
  const ProjectCard({required this.project, required this.onTap, super.key});

  final Project project;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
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
          Pill(label: 'Erstellt am ${dateLabel(project.createdAt)}'),
        ],
      ),
    );
  }
}
