import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/session/app_state.dart';

/// Auswahl der gespeicherten Instanzen (FR-MOB-02: mehrere Instanzen, zwischen ihnen wechseln).
Future<void> showInstanceSheet(BuildContext context, AppState state) {
  return showModalBottomSheet<void>(
    context: context,
    builder: (sheetContext) {
      return SafeArea(
        child: ListenableBuilder(
          listenable: state,
          builder: (context, _) {
            final active = state.activeInstance;
            return Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const ListTile(
                  title: Text('Instanzen'),
                  subtitle: Text('Zwischen gespeicherten Instanzen wechseln'),
                ),
                for (final instance in state.instances)
                  ListTile(
                    leading: Icon(
                      instance.id == active?.id
                          ? Icons.check_circle
                          : Icons.dns_outlined,
                    ),
                    title: Text(instance.label),
                    subtitle: Text(
                      instance.sessionCookie == null
                          ? 'Abgemeldet'
                          : 'Angemeldet',
                    ),
                    onTap: () async {
                      Navigator.of(sheetContext).pop();
                      await state.switchTo(instance.id);
                    },
                  ),
                ListTile(
                  leading: const Icon(Icons.add),
                  title: const Text('Neue Instanz hinzufügen'),
                  onTap: () async {
                    Navigator.of(sheetContext).pop();
                    await state.beginNewInstance();
                  },
                ),
              ],
            );
          },
        ),
      );
    },
  );
}
