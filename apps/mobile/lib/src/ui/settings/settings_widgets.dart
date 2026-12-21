import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/settings.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/settings/validators.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/widgets.dart';

/// Text of a form problem in the active language.
String problemText(AppLocalizations l10n, FieldProblem? problem) =>
    switch (problem) {
      null => '',
      FieldProblem.required => l10n.problemRequired,
      FieldProblem.tooLong => l10n.problemTooLong,
      FieldProblem.handle => l10n.problemHandle,
      FieldProblem.capability => l10n.problemCapability,
      FieldProblem.model => l10n.problemModel,
      FieldProblem.alias => l10n.problemAlias,
      FieldProblem.command => l10n.problemCommand,
      FieldProblem.gitUrl => l10n.problemGitUrl,
      FieldProblem.branch => l10n.problemBranch,
      FieldProblem.duplicateHandle => l10n.problemDuplicateHandle,
      FieldProblem.codexEditAndRun => l10n.problemCodexEditAndRun,
      FieldProblem.number => l10n.problemNumber,
    };

/// Text for `errorText` of an input: `null` when there is no problem.
String? problemOrNull(AppLocalizations l10n, FieldProblem? problem) =>
    problem == null ? null : problemText(l10n, problem);

/// Shows an error of a settings action at the bottom of the screen.
void showSettingsError(BuildContext context, Object error, String fallback) {
  final l10n = AppLocalizations.of(context);
  final text = error is OrcaException
      ? localizedErrorText(l10n, error)
      : fallback;
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
}

/// Short confirmation at the bottom of the screen.
void showSettingsInfo(BuildContext context, String text) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
}

/// Asks before a destructive step; `true` when confirmed.
Future<bool> confirmAction(
  BuildContext context, {
  required String text,
  required String confirmLabel,
}) async {
  final l10n = AppLocalizations.of(context);
  final colors = OrcaColors.of(context);
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      content: Text(text),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(false),
          child: Text(l10n.cancel),
        ),
        TextButton(
          onPressed: () => Navigator.of(dialogContext).pop(true),
          style: TextButton.styleFrom(
            foregroundColor: colors.danger.foreground,
          ),
          child: Text(confirmLabel),
        ),
      ],
    ),
  );
  return confirmed ?? false;
}

/// A short note above a settings form (read-only, only managers).
class SettingsNote extends StatelessWidget {
  const SettingsNote({
    required this.text,
    this.icon = Icons.lock_outline,
    super.key,
  });

  final String text;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final tone = OrcaColors.of(context).tone(Tone.warning);
    return Container(
      margin: const EdgeInsets.only(bottom: 16),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tone.background,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18, color: tone.foreground),
          const SizedBox(width: 10),
          Expanded(
            child: Text(text, style: TextStyle(color: tone.foreground)),
          ),
        ],
      ),
    );
  }
}

/// Muted explanation under a heading.
class SettingsHint extends StatelessWidget {
  const SettingsHint(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 16),
    child: Text(
      text,
      style: TextStyle(color: OrcaColors.of(context).mutedForeground),
    ),
  );
}

/// Loads data once and shows loading, error with retry, or [builder].
class LoadedView<T> extends StatefulWidget {
  const LoadedView({required this.load, required this.builder, super.key});

  final Future<T> Function() load;
  final Widget Function(BuildContext context, T data, VoidCallback reload)
  builder;

  @override
  State<LoadedView<T>> createState() => _LoadedViewState<T>();
}

class _LoadedViewState<T> extends State<LoadedView<T>> {
  late Future<T> _future = widget.load();

  void _reload() => setState(() => _future = widget.load());

  @override
  Widget build(BuildContext context) => FutureBuilder<T>(
    future: _future,
    builder: (context, snapshot) {
      if (snapshot.connectionState != ConnectionState.done) {
        return const Center(child: CircularProgressIndicator());
      }
      final data = snapshot.data;
      final error = snapshot.error;
      if (error != null || data == null) {
        final l10n = AppLocalizations.of(context);
        return ErrorRetry(
          message: error is OrcaException
              ? localizedErrorText(l10n, error)
              : l10n.loadFailed,
          onRetry: _reload,
        );
      }
      return widget.builder(context, data, _reload);
    },
  );
}

/// Label of a permission mode.
String permissionLabel(AppLocalizations l10n, PermissionMode mode) =>
    switch (mode) {
      PermissionMode.readOnly => l10n.permReadOnly,
      PermissionMode.edit => l10n.permEdit,
      PermissionMode.editAndRun => l10n.permEditAndRun,
      PermissionMode.full => l10n.permFull,
    };

/// Explanation of a permission mode.
String permissionHelp(AppLocalizations l10n, PermissionMode mode) =>
    switch (mode) {
      PermissionMode.readOnly => l10n.permReadOnlyHelp,
      PermissionMode.edit => l10n.permEditHelp,
      PermissionMode.editAndRun => l10n.permEditAndRunHelp,
      PermissionMode.full => l10n.permFullHelp,
    };

/// Runs [action] and keeps a button busy meanwhile; shows errors as a snack bar.
Future<T?> runBusy<T>(
  State state,
  void Function(bool busy) setBusy,
  Future<T> Function() action, {
  required String failure,
}) async {
  setBusy(true);
  try {
    return await action();
  } on OrcaException catch (error) {
    if (state.mounted) {
      showSettingsError(state.context, error, failure);
    }
    return null;
  } finally {
    if (state.mounted) {
      setBusy(false);
    }
  }
}

/// Starts [future] without waiting; for button callbacks.
void fireAndForget(Future<void> future) => unawaited(future);

/// Reasoning effort of an agent; `null` = the CLI's default. Read only without [onChanged].
class EffortField extends StatelessWidget {
  const EffortField({required this.value, required this.onChanged, super.key});

  final String? value;
  final ValueChanged<String?>? onChanged;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return DropdownButtonFormField<String?>(
      initialValue: value,
      isExpanded: true,
      decoration: InputDecoration(
        labelText: l10n.agentEffort,
        helperText: l10n.agentEffortHint,
        helperMaxLines: 3,
      ),
      items: [
        DropdownMenuItem(value: null, child: Text(l10n.agentEffortDefault)),
        for (final level in agentEfforts)
          DropdownMenuItem(value: level, child: Text(level)),
      ],
      onChanged: onChanged,
    );
  }
}
