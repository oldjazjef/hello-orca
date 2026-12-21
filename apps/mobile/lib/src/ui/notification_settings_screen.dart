import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/notifications/notification_controller.dart';
import 'package:orca_mobile/src/notifications/notification_settings.dart';
import 'package:orca_mobile/src/session/app_state.dart';

/// Which events notify, and for which projects of the active server.
class NotificationSettingsScreen extends StatefulWidget {
  const NotificationSettingsScreen({
    required this.state,
    required this.controller,
    super.key,
  });

  final AppState state;
  final NotificationController controller;

  @override
  State<NotificationSettingsScreen> createState() =>
      _NotificationSettingsScreenState();
}

class _NotificationSettingsScreenState
    extends State<NotificationSettingsScreen> {
  late final Future<List<Project>> _projects = _loadProjects();
  bool _denied = false;

  Future<List<Project>> _loadProjects() async {
    final api = widget.state.api!;
    return [
      for (final workspace in await api.listWorkspaces())
        ...await api.listProjects(workspace.id),
    ];
  }

  Future<void> _toggle(bool on) async {
    final result = await widget.controller.setEnabled(on);
    if (mounted) {
      setState(() => _denied = result == EnableResult.permissionDenied);
    }
  }

  String _label(AppLocalizations l10n, NotifyEvent event) => switch (event) {
    NotifyEvent.question => l10n.notifyEventQuestion,
    NotifyEvent.login => l10n.notifyEventLogin,
    NotifyEvent.plan => l10n.notifyEventPlan,
    NotifyEvent.approval => l10n.notifyEventApproval,
    NotifyEvent.conflict => l10n.notifyEventConflict,
    NotifyEvent.knowledge => l10n.notifyEventKnowledge,
    NotifyEvent.done => l10n.notifyEventDone,
  };

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.notifySettingsTitle)),
      body: ListenableBuilder(
        listenable: widget.controller,
        builder: (context, _) {
          final settings = widget.controller.settings;
          return ListView(
            padding: const EdgeInsets.only(bottom: 32),
            children: [
              Padding(
                padding: const EdgeInsets.all(16),
                child: Text(l10n.notifySettingsIntro),
              ),
              SwitchListTile(
                title: Text(l10n.notifySwitch),
                value: settings.enabled,
                onChanged: (on) => unawaited(_toggle(on)),
              ),
              if (_denied)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Text(
                    l10n.notifyPermissionDenied,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              if (settings.enabled) ...[
                _Header(l10n.notifyEventsHeader),
                for (final event in NotifyEvent.values)
                  CheckboxListTile(
                    title: Text(_label(l10n, event)),
                    value: settings.events.contains(event),
                    onChanged: (on) => unawaited(
                      widget.controller.setEvent(event, on: on ?? false),
                    ),
                  ),
                _Header(l10n.notifyProjectsHeader),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Text(l10n.notifyProjectsHint),
                ),
                FutureBuilder<List<Project>>(
                  future: _projects,
                  builder: (context, snapshot) {
                    if (snapshot.connectionState != ConnectionState.done) {
                      return const Padding(
                        padding: EdgeInsets.all(24),
                        child: Center(child: CircularProgressIndicator()),
                      );
                    }
                    final projects = snapshot.data;
                    if (snapshot.error is OrcaException || projects == null) {
                      return Padding(
                        padding: const EdgeInsets.all(16),
                        child: Text(l10n.notifyProjectsFailed),
                      );
                    }
                    return Column(
                      children: [
                        for (final project in projects)
                          SwitchListTile(
                            title: Text(project.name),
                            value: !settings.mutedProjectIds.contains(
                              project.id,
                            ),
                            onChanged: (on) => unawaited(
                              widget.controller.setProject(project.id, on: on),
                            ),
                          ),
                      ],
                    );
                  },
                ),
              ],
            ],
          );
        },
      ),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 24, 16, 4),
    child: Text(text, style: Theme.of(context).textTheme.titleSmall),
  );
}
