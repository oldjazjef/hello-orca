import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/ui/settings/knowledge_screen.dart';
import 'package:orca_mobile/src/ui/settings/project_sections.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';
import 'package:orca_mobile/src/ui/settings/teams_screens.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// What happened in the settings, for the project screen.
enum ProjectSettingsResult { deleted }

/// Settings of a project like in the web app: one entry per section, each opens its own screen. Members see teams,
/// repositories and runners; owners and admins also merge, coordinator, storage, remote work and delete.
class ProjectSettingsScreen extends StatefulWidget {
  const ProjectSettingsScreen({
    required this.settings,
    required this.onProjectChanged,
    super.key,
  });

  final ProjectSettingsContext settings;

  /// The project changed (remote work turned off).
  final ValueChanged<Project> onProjectChanged;

  @override
  State<ProjectSettingsScreen> createState() => _ProjectSettingsScreenState();
}

class _ProjectSettingsScreenState extends State<ProjectSettingsScreen> {
  late ProjectSettingsContext _settings = widget.settings;

  void _open(Widget Function(ProjectSettingsContext settings) screen) {
    unawaited(
      Navigator.of(context)
          .push(MaterialPageRoute<void>(builder: (_) => screen(_settings))),
    );
  }

  void _projectChanged(Project project) {
    setState(
      () => _settings = ProjectSettingsContext(
        api: _settings.api,
        workspaceId: _settings.workspaceId,
        project: project,
        userId: _settings.userId,
        canAdmin: _settings.canAdmin,
      ),
    );
    widget.onProjectChanged(project);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final s = _settings;
    final entries =
        <
          (
            String,
            IconData,
            String,
            String,
            Widget Function(ProjectSettingsContext),
          )
        >[
          if (s.canAdmin)
            (
              'general',
              Icons.tune,
              l10n.sectionGeneral,
              l10n.sectionGeneralHint,
              (settings) => GeneralScreen(
                settings: settings,
                onChanged: _projectChanged,
              ),
            ),
          (
            'teams',
            Icons.groups_outlined,
            l10n.sectionTeams,
            l10n.sectionTeamsHint,
            (settings) => ProjectTeamsScreen(
              api: settings.api,
              workspaceId: settings.workspaceId,
              projectId: settings.projectId,
              readOnly: settings.readOnly,
            ),
          ),
          (
            'repositories',
            Icons.source_outlined,
            l10n.sectionRepositories,
            l10n.sectionRepositoriesHint,
            (settings) => RepositoriesScreen(settings: settings),
          ),
          (
            'runner',
            Icons.dns_outlined,
            l10n.sectionRunner,
            l10n.sectionRunnerHint,
            (settings) => RunnerScreen(settings: settings),
          ),
          (
            'knowledge',
            Icons.lightbulb_outline,
            l10n.sectionKnowledge,
            l10n.sectionKnowledgeHint,
            (settings) => KnowledgeSettingsScreen(settings: settings),
          ),
          if (s.canAdmin) ...[
            (
              'merge',
              Icons.merge_type,
              l10n.sectionMerge,
              l10n.sectionMergeHint,
              (settings) => MergeScreen(settings: settings),
            ),
            (
              'coordinator',
              Icons.hub_outlined,
              l10n.sectionCoordinator,
              l10n.sectionCoordinatorHint,
              (settings) => CoordinatorScreen(settings: settings),
            ),
            (
              'storage',
              Icons.storage_outlined,
              l10n.sectionStorage,
              l10n.sectionStorageHint,
              (settings) => StorageScreen(settings: settings),
            ),
            (
              'remote',
              Icons.phone_android,
              l10n.sectionRemote,
              l10n.sectionRemoteHint,
              (settings) => RemoteWorkScreen(
                settings: settings,
                onChanged: _projectChanged,
              ),
            ),
            (
              'delete',
              Icons.delete_forever_outlined,
              l10n.sectionDelete,
              l10n.sectionDeleteHint,
              (settings) => DeleteProjectScreen(
                settings: settings,
                onDeleted: () => Navigator.of(context)
                  ..pop()
                  ..pop(ProjectSettingsResult.deleted),
              ),
            ),
          ],
        ];
    final colors = OrcaColors.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.projectSettings)),
      body: ListView(
        padding: const EdgeInsets.symmetric(vertical: 8),
        children: [
          if (s.readOnly)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: SettingsNote(text: l10n.settingsReadOnly),
            ),
          for (final (id, icon, title, subtitle, screen) in entries)
            ListTile(
              key: Key('settings-$id'),
              leading: Icon(
                icon,
                color: id == 'delete' ? colors.danger.foreground : null,
              ),
              title: Text(title),
              subtitle: Text(subtitle),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => _open(screen),
            ),
        ],
      ),
    );
  }
}
