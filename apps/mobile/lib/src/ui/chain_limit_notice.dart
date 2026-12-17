import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/chat/chain_limit.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/core/errors.dart';
import 'package:orca_mobile/src/ui/error_text.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Text for the limit a held job's chain has reached, e.g. `25 jobs`; the server text if it does not fit the pattern.
String chainLimitText(AppLocalizations l10n, String? queueReason) {
  final limit = parseChainLimit(queueReason);
  if (limit == null) {
    return queueReason ?? '';
  }
  return switch (limit.kind) {
    ChainLimitKind.jobs => l10n.chainLimitJobs(limit.value),
    ChainLimitKind.runtime => l10n.chainLimitRuntime(limit.value),
    ChainLimitKind.cost => l10n.chainLimitCost(limit.value),
    ChainLimitKind.tokens => l10n.chainLimitTokens(limit.value),
  };
}

/// Loop protection notice on a job whose automatic chain has reached a limit. "Continue" gives the chain its limits
/// once more, "Stop" cancels its waiting jobs. Without [actions] (read-only project) there are no buttons.
class ChainLimitNotice extends StatefulWidget {
  const ChainLimitNotice({required this.job, this.actions, super.key});

  final Job job;
  final ChainActions? actions;

  @override
  State<ChainLimitNotice> createState() => _ChainLimitNoticeState();
}

class _ChainLimitNoticeState extends State<ChainLimitNotice> {
  bool _busy = false;
  String? _error;

  Future<void> _decide({required bool proceed}) async {
    final actions = widget.actions;
    if (actions == null) {
      return;
    }
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await actions.decideChain(widget.job.id, proceed: proceed);
    } on OrcaException catch (exception) {
      if (mounted) {
        setState(() => _error = localizedErrorText(l10n, exception));
      }
    } on Object {
      if (mounted) {
        setState(() => _error = l10n.chainDecisionFailed);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.job.chainHeld) {
      return const SizedBox.shrink();
    }
    final l10n = AppLocalizations.of(context);
    final colors = OrcaColors.of(context);
    final tone = colors.tone(Tone.warning);
    final actions = widget.actions;
    return Container(
      key: const Key('chain-limit'),
      width: double.infinity,
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: tone.background,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.chainLimitMessage(
              chainLimitText(l10n, widget.job.queueReason),
            ),
            style: TextStyle(
              color: tone.foreground,
              fontWeight: FontWeight.w600,
            ),
          ),
          if (actions != null) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                FilledButton(
                  key: const Key('chain-continue'),
                  onPressed: _busy
                      ? null
                      : () => unawaited(_decide(proceed: true)),
                  child: Text(l10n.chainContinue),
                ),
                OutlinedButton(
                  key: const Key('chain-stop'),
                  onPressed: _busy
                      ? null
                      : () => unawaited(_decide(proceed: false)),
                  child: Text(l10n.chainStop),
                ),
              ],
            ),
          ],
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(_error!, style: TextStyle(color: colors.destructive)),
            ),
        ],
      ),
    );
  }
}
