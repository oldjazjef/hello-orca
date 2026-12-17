import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/notifications/notification_controller.dart';
import 'package:orca_mobile/src/session/language_preference.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/demo_mode_frame.dart';
import 'package:orca_mobile/src/ui/home_screen.dart';
import 'package:orca_mobile/src/ui/login_screen.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/unreachable_view.dart';

/// Root of the app: shows the sign-in form, the workspace list or a notice depending on the sign-in state.
class OrcaApp extends StatelessWidget {
  const OrcaApp({required this.state, this.notifications, super.key});

  final AppState state;

  /// Notification settings; `null` where there are none (tests).
  final NotificationController? notifications;

  @override
  Widget build(BuildContext context) {
    // Rebuild on language changes; the screens listen to the state themselves for everything else.
    return ListenableBuilder(
      listenable: state,
      builder: (context, _) => MaterialApp(
        onGenerateTitle: (context) => AppLocalizations.of(context).appTitle,
        debugShowCheckedModeBanner: false,
        // Light and dark like the web UI; the app follows the device setting.
        theme: orcaTheme(Brightness.light),
        darkTheme: orcaTheme(Brightness.dark),
        // `null` follows the device language; unsupported device languages fall back to the first supported one.
        locale: state.locale,
        supportedLocales: supportedAppLocales,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        // In demo mode a banner on top of every screen says that nothing is real.
        builder: (context, child) => state.isDemo
            ? DemoModeFrame(state: state, child: child ?? const SizedBox())
            : child ?? const SizedBox(),
        home: _homeFor(state, notifications),
      ),
    );
  }
}

Widget _homeFor(AppState state, NotificationController? notifications) {
  return switch (state.status) {
    AppStatus.loading => const Scaffold(
      body: Center(child: CircularProgressIndicator()),
    ),
    AppStatus.signedOut => LoginScreen(state: state),
    AppStatus.unreachable => UnreachableView(state: state),
    AppStatus.signedIn => HomeScreen(
      state: state,
      notifications: notifications,
    ),
  };
}
