import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/session/app_state.dart';

/// Language choice: follow the device language, English or German. The choice is stored on the device.
Future<void> showLanguageSheet(BuildContext context, AppState state) {
  return showModalBottomSheet<void>(
    context: context,
    builder: (sheetContext) {
      final l10n = AppLocalizations.of(sheetContext);
      final options = <(Locale?, String)>[
        (null, l10n.languageSystem),
        (const Locale('en'), l10n.languageEnglish),
        (const Locale('de'), l10n.languageGerman),
      ];
      return SafeArea(
        child: ListenableBuilder(
          listenable: state,
          builder: (context, _) => Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(title: Text(l10n.language)),
              for (final (locale, label) in options)
                ListTile(
                  key: Key('language-${locale?.languageCode ?? 'system'}'),
                  leading: Icon(
                    state.locale?.languageCode == locale?.languageCode
                        ? Icons.radio_button_checked
                        : Icons.radio_button_unchecked,
                  ),
                  title: Text(label),
                  onTap: () async {
                    Navigator.of(sheetContext).pop();
                    await state.setLocale(locale);
                  },
                ),
            ],
          ),
        ),
      );
    },
  );
}
