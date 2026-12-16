import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/session/app_state.dart';

/// Choice of the saved instances (FR-MOB-02: several instances, switch between them).
Future<void> showInstanceSheet(BuildContext context, AppState state) {
  return showModalBottomSheet<void>(
    context: context,
    builder: (sheetContext) {
      final l10n = AppLocalizations.of(sheetContext);
      return SafeArea(
        child: ListenableBuilder(
          listenable: state,
          builder: (context, _) {
            final active = state.activeInstance;
            return Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                ListTile(
                  title: Text(l10n.instancesTitle),
                  subtitle: Text(l10n.instancesSubtitle),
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
                          ? l10n.instanceSignedOut
                          : l10n.instanceSignedIn,
                    ),
                    onTap: () async {
                      Navigator.of(sheetContext).pop();
                      await state.switchTo(instance.id);
                    },
                  ),
                ListTile(
                  leading: const Icon(Icons.add),
                  title: Text(l10n.addInstance),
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
