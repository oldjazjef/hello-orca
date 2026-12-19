import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/projects.dart';
import 'package:orca_mobile/src/api/orca_api_client.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/settings/validators.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/settings/settings_widgets.dart';

/// "New project" like the dialog of the web app: name and description. Returns the new project.
Future<Project?> showCreateProjectSheet(
  BuildContext context, {
  required OrcaApiClient api,
  required String workspaceId,
}) => showModalBottomSheet<Project>(
  context: context,
  isScrollControlled: true,
  showDragHandle: true,
  builder: (_) => _CreateProjectForm(api: api, workspaceId: workspaceId),
);

class _CreateProjectForm extends StatefulWidget {
  const _CreateProjectForm({required this.api, required this.workspaceId});

  final OrcaApiClient api;
  final String workspaceId;

  @override
  State<_CreateProjectForm> createState() => _CreateProjectFormState();
}

class _CreateProjectFormState extends State<_CreateProjectForm> {
  final _name = TextEditingController();
  final _description = TextEditingController();
  FieldProblem? _nameProblem;
  FieldProblem? _descriptionProblem;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _name.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _nameProblem = checkName(_name.text, max: 100);
      _descriptionProblem = checkText(_description.text, 2000);
      _error = null;
    });
    if (_nameProblem != null || _descriptionProblem != null || _busy) {
      return;
    }
    setState(() => _busy = true);
    try {
      final project = await widget.api.createProject(
        widget.workspaceId,
        name: _name.text,
        description: _description.text,
      );
      if (mounted) {
        Navigator.of(context).pop(project);
      }
    } on OrcaException catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = error.code == null
              ? error.message
              : '${l10n.newProjectFailed} ${localizedErrorText(l10n, error)}';
        });
      }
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
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.newProject, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 16),
          TextField(
            key: const Key('new-project-name'),
            controller: _name,
            autofocus: true,
            textInputAction: TextInputAction.next,
            decoration: InputDecoration(
              labelText: l10n.newProjectName,
              errorText: problemOrNull(l10n, _nameProblem),
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('new-project-description'),
            controller: _description,
            minLines: 2,
            maxLines: 5,
            decoration: InputDecoration(
              labelText: l10n.newProjectDescription,
              errorText: problemOrNull(l10n, _descriptionProblem),
            ),
          ),
          if (_error case final error?) ...[
            const SizedBox(height: 12),
            Text(
              error,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ],
          const SizedBox(height: 20),
          FilledButton(
            key: const Key('new-project-submit'),
            onPressed: _busy ? null : _submit,
            child: Text(l10n.newProjectCreate),
          ),
        ],
      ),
    );
  }
}
