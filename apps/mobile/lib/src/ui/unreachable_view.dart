import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/instance_sheet.dart';

/// Notice shown when the active instance is not reachable. The session stays stored.
class UnreachableView extends StatelessWidget {
  const UnreachableView({required this.state, super.key});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final instance = state.activeInstance;
    final error = state.error;
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.cloud_off, size: 56),
              const SizedBox(height: 16),
              Text(
                instance?.label ?? l10n.instanceFallbackName,
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 8),
              Text(
                error == null
                    ? l10n.instanceUnreachableDefault
                    : localizedErrorText(l10n, error),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 24),
              FilledButton(onPressed: state.retry, child: Text(l10n.retry)),
              const SizedBox(height: 8),
              TextButton(
                onPressed: () => showInstanceSheet(context, state),
                child: Text(l10n.chooseOtherInstance),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
