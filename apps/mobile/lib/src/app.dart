import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/home_screen.dart';
import 'package:orca_mobile/src/ui/login_screen.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/ui/unreachable_view.dart';

/// Wurzel der App: wählt je nach Anmeldezustand das Anmeldeformular, die Workspace-Liste oder einen Hinweis.
class OrcaApp extends StatelessWidget {
  const OrcaApp({required this.state, super.key});

  final AppState state;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'hello-orca',
      debugShowCheckedModeBanner: false,
      // Hell und dunkel wie die Weboberfläche; die App folgt der Einstellung des Geräts.
      theme: orcaTheme(Brightness.light),
      darkTheme: orcaTheme(Brightness.dark),
      home: ListenableBuilder(
        listenable: state,
        builder: (context, _) => _homeFor(state),
      ),
    );
  }
}

Widget _homeFor(AppState state) {
  return switch (state.status) {
    AppStatus.loading => const Scaffold(
      body: Center(child: CircularProgressIndicator()),
    ),
    AppStatus.signedOut => LoginScreen(state: state),
    AppStatus.unreachable => UnreachableView(state: state),
    AppStatus.signedIn => HomeScreen(state: state),
  };
}
