import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/project_chat_screen.dart';

/// Projekte eines Workspaces, auf die der Benutzer Zugriff hat (FR-MOB-04).
class ProjectsScreen extends StatefulWidget {
  const ProjectsScreen({
    required this.state,
    required this.workspace,
    super.key,
  });

  final AppState state;
  final WorkspaceSummary workspace;

  @override
  State<ProjectsScreen> createState() => _ProjectsScreenState();
}

class _ProjectsScreenState extends State<ProjectsScreen> {
  late Future<List<Project>> _projects = _load();

  OrcaApiClient get _api => widget.state.api!;

  Future<List<Project>> _load() => _api.listProjects(widget.workspace.id);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.workspace.name)),
      body: FutureBuilder<List<Project>>(
        future: _projects,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          final error = snapshot.error;
          if (error != null) {
            return Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    error is OrcaException
                        ? error.message
                        : 'Die Projekte konnten nicht geladen werden.',
                  ),
                  const SizedBox(height: 12),
                  FilledButton(
                    onPressed: () => setState(() => _projects = _load()),
                    child: const Text('Erneut laden'),
                  ),
                ],
              ),
            );
          }
          final projects = snapshot.data ?? const <Project>[];
          if (projects.isEmpty) {
            return const Center(
              child: Text('Keine Projekte in diesem Workspace.'),
            );
          }
          return ListView(
            children: [
              for (final project in projects)
                ListTile(
                  leading: const Icon(Icons.folder_outlined),
                  title: Text(project.name),
                  subtitle: project.description.isEmpty
                      ? null
                      : Text(project.description),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => ProjectChatScreen(
                        state: widget.state,
                        workspaceId: widget.workspace.id,
                        project: project,
                      ),
                    ),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }
}
