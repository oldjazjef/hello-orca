import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/session/app_state.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Shows a «Demo mode» strip above every screen while the app runs on simulated data.
class DemoModeFrame extends StatelessWidget {
  const DemoModeFrame({required this.state, required this.child, super.key});

  final AppState state;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context).warning;
    final media = MediaQuery.of(context);
    return Column(
      children: [
        Material(
          color: colors.background,
          child: Padding(
            padding: EdgeInsets.only(
              top: media.padding.top,
              left: media.padding.left,
              right: media.padding.right,
            ),
            child: Semantics(
              container: true,
              liveRegion: true,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 6, 4, 6),
                child: Row(
                  children: [
                    Icon(
                      Icons.science_outlined,
                      size: 18,
                      color: colors.foreground,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        l10n.demoModeBanner,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: colors.foreground,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    TextButton(
                      style: TextButton.styleFrom(
                        foregroundColor: colors.foreground,
                        visualDensity: VisualDensity.compact,
                      ),
                      onPressed: () => unawaited(state.signOut()),
                      child: Text(l10n.demoModeLeave),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
        Expanded(
          // The screens below no longer need to keep clear of the status bar.
          child: MediaQuery(
            data: media.removePadding(removeTop: true),
            child: child,
          ),
        ),
      ],
    );
  }
}
