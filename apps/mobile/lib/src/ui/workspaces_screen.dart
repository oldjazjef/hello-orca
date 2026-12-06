import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/auth.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/instance_sheet.dart';
import 'package:orca_mobile/src/ui/projects_screen.dart';

/// Workspaces des Benutzers (FR-MOB-03). Verwaltung bleibt der Webapp vorbehalten (FR-MOB-09).
class WorkspacesScreen extends StatefulWidget {
  const WorkspacesScreen({required this.state, super.key});

  final AppState state;

  @override
  State<WorkspacesScreen> createState() => _WorkspacesScreenState();
}

class _WorkspacesScreenState extends State<WorkspacesScreen> {
  late Future<List<WorkspaceSummary>> _workspaces = _load();

  OrcaApiClient get _api => widget.state.api!;

  Future<List<WorkspaceSummary>> _load() => _api.listWorkspaces();

  Future<void> _signOut() => widget.state.signOut();

  @override
  Widget build(BuildContext context) {
    final user = widget.state.user;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Workspaces'),
        actions: [
          PopupMenuButton<String>(
            onSelected: (choice) async {
              if (choice == 'instance') {
                await showInstanceSheet(context, widget.state);
              } else if (choice == 'logout') {
                await _signOut();
              }
            },
            itemBuilder: (context) => const [
              PopupMenuItem(value: 'instance', child: Text('Instanz wechseln')),
              PopupMenuItem(value: 'logout', child: Text('Abmelden')),
            ],
          ),
        ],
      ),
      body: FutureBuilder<List<WorkspaceSummary>>(
        future: _workspaces,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          final error = snapshot.error;
          if (error != null) {
            return _ErrorView(
              message: error is OrcaException
                  ? error.message
                  : 'Die Workspaces konnten nicht geladen werden.',
              onRetry: () => setState(() => _workspaces = _load()),
            );
          }
          final workspaces = snapshot.data ?? const <WorkspaceSummary>[];
          if (workspaces.isEmpty) {
            return const Center(
              child: Text('Du bist noch in keinem Workspace.'),
            );
          }
          return RefreshIndicator(
            onRefresh: () async {
              setState(() => _workspaces = _load());
              await _workspaces;
            },
            child: ListView(
              children: [
                if (user != null)
                  ListTile(
                    leading: const Icon(Icons.person_outline),
                    title: Text(user.displayName),
                    subtitle: Text(user.email),
                  ),
                for (final workspace in workspaces)
                  ListTile(
                    leading: const Icon(Icons.business_outlined),
                    title: Text(workspace.name),
                    subtitle: Text(_roleLabel(workspace.role)),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => ProjectsScreen(
                          state: widget.state,
                          workspace: workspace,
                        ),
                      ),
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

String _roleLabel(WorkspaceRole role) => switch (role) {
  WorkspaceRole.owner => 'Eigentümer',
  WorkspaceRole.admin => 'Administration',
  WorkspaceRole.member => 'Mitglied',
};

/// Fehleranzeige mit Wiederholen-Knopf, wird von mehreren Listen genutzt.
class _ErrorView extends StatelessWidget {
  const _ErrorView({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(message, textAlign: TextAlign.center),
          const SizedBox(height: 12),
          FilledButton(onPressed: onRetry, child: const Text('Erneut laden')),
        ],
      ),
    );
  }
}
