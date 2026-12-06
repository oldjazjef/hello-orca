import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/instance_sheet.dart';

/// Hinweis, wenn die aktive Instanz nicht erreichbar ist. Die Session bleibt gespeichert.
class UnreachableView extends StatelessWidget {
  const UnreachableView({required this.state, super.key});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    final instance = state.activeInstance;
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
                instance?.label ?? 'Instanz',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 8),
              Text(
                state.error ?? 'Die Instanz ist nicht erreichbar.',
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 24),
              FilledButton(
                onPressed: state.retry,
                child: const Text('Erneut versuchen'),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: () => showInstanceSheet(context, state),
                child: const Text('Andere Instanz wählen'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
