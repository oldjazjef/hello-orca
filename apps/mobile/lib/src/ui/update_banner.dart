import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/ui/theme.dart';
import 'package:orca_mobile/src/update/app_update.dart';
import 'package:url_launcher/url_launcher.dart';

/// Opens a link outside the app; replaceable in tests.
typedef OpenLink = Future<void> Function(Uri url);

Future<void> _openExternally(Uri url) async {
  await launchUrl(url, mode: LaunchMode.externalApplication);
}

/// Notice on the overview when a newer APK is on GitHub: download or "later" (hides it until the next version).
class UpdateBanner extends StatefulWidget {
  const UpdateBanner({
    required this.checker,
    this.openLink = _openExternally,
    super.key,
  });

  final AppUpdateChecker checker;
  final OpenLink openLink;

  @override
  State<UpdateBanner> createState() => _UpdateBannerState();
}

class _UpdateBannerState extends State<UpdateBanner> {
  AppUpdate? _update;

  @override
  void initState() {
    super.initState();
    unawaited(
      widget.checker.check().then((update) {
        if (mounted) {
          setState(() => _update = update);
        }
      }),
    );
  }

  void _dismiss(AppUpdate update) {
    setState(() => _update = null);
    unawaited(widget.checker.dismiss(update.version));
  }

  @override
  Widget build(BuildContext context) {
    final update = _update;
    if (update == null) {
      return const SizedBox.shrink();
    }
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final tone = colors.tone(Tone.success);
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Container(
        key: const ValueKey('update-banner'),
        padding: const EdgeInsets.all(OrcaSizes.cardPadding),
        decoration: BoxDecoration(
          color: tone.background,
          borderRadius: BorderRadius.circular(OrcaSizes.cardRadius),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.system_update, color: tone.foreground),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    l10n.updateAvailable(update.version),
                    style: TextStyle(
                      color: tone.foreground,
                      fontWeight: FontWeight.w600,
                      fontSize: 16,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              l10n.updateAvailableDetail,
              style: TextStyle(color: tone.foreground),
            ),
            const SizedBox(height: 12),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                TextButton(
                  onPressed: () => _dismiss(update),
                  style: TextButton.styleFrom(foregroundColor: tone.foreground),
                  child: Text(l10n.updateLater),
                ),
                const SizedBox(width: 8),
                FilledButton.icon(
                  onPressed: () =>
                      unawaited(widget.openLink(update.downloadUrl)),
                  icon: const Icon(Icons.download),
                  label: Text(l10n.updateDownload),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
