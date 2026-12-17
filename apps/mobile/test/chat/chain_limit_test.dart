import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:orca_mobile/l10n/app_localizations_de.dart';
import 'package:orca_mobile/l10n/app_localizations_en.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/chat/chain_limit.dart';
import 'package:orca_mobile/src/chat/plan_actions.dart';
import 'package:orca_mobile/src/ui/chain_limit_notice.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';

import '../support/fixtures.dart';
import '../support/localized_app.dart';

class _Actions implements ChainActions {
  final List<bool> decisions = <bool>[];

  @override
  Future<void> decideChain(String jobId, {required bool proceed}) async {
    decisions.add(proceed);
  }
}

Job heldJob() => Job.fromJson({
  ...jobJson(status: 'queued'),
  'chainHeld': true,
  'queueReason': 'Loop protection: chain limit reached (25 jobs)',
});

void main() {
  test('parses the limit from the queue reason', () {
    expect(parseChainLimit('Loop protection: x (25 jobs)'), (
      value: '25',
      kind: ChainLimitKind.jobs,
    ));
    expect(parseChainLimit('Loop protection: x (30 min run time)'), (
      value: '30 min',
      kind: ChainLimitKind.runtime,
    ));
    expect(parseChainLimit('something else'), isNull);
    expect(parseChainLimit(null), isNull);
  });

  test('limit text is translated, the server text stays as fallback', () {
    expect(chainLimitText(AppLocalizationsEn(), 'a (25 jobs)'), '25 jobs');
    expect(chainLimitText(AppLocalizationsDe(), 'a (25 jobs)'), '25 Jobs');
    expect(chainLimitText(AppLocalizationsEn(), 'plain'), 'plain');
  });

  test('older servers without chainHeld and verify still parse', () {
    final job = Job.fromJson(jobJson());
    expect(job.chainHeld, isFalse);
    expect(job.verify, isNull);
  });

  test('verify result text', () {
    final l10n = AppLocalizationsEn();
    JobVerify verify({required bool ok, required int rounds}) =>
        JobVerify(ok: ok, repairRounds: rounds, command: 'pnpm test');
    expect(verifyText(l10n, null), isNull);
    expect(verifyText(l10n, verify(ok: true, rounds: 0)), 'green: pnpm test');
    expect(
      verifyText(l10n, verify(ok: true, rounds: 2)),
      'green after 2 repair rounds: pnpm test',
    );
    expect(
      verifyText(l10n, verify(ok: false, rounds: 5)),
      'red after 5 repair rounds: pnpm test',
    );
  });

  testWidgets('notice offers continue and stop', (tester) async {
    final actions = _Actions();
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(
          body: ChainLimitNotice(job: heldJob(), actions: actions),
        ),
      ),
    );
    expect(find.textContaining('25 jobs'), findsOneWidget);
    await tester.tap(find.byKey(const Key('chain-continue')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('chain-stop')));
    await tester.pump();
    expect(actions.decisions, [true, false]);
  });

  testWidgets('read-only project: notice without buttons', (tester) async {
    await tester.pumpWidget(
      localizedApp(
        home: Scaffold(body: ChainLimitNotice(job: heldJob())),
      ),
    );
    expect(find.byKey(const Key('chain-limit')), findsOneWidget);
    expect(find.byKey(const Key('chain-continue')), findsNothing);
  });
}
