import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/l10n/app_localizations_en.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';

import '../support/fixtures.dart';

Job job(Map<String, Object?> changes, {String status = 'running'}) =>
    Job.fromJson({...jobJson(status: status), ...changes});

final DateTime now = DateTime.utc(2026, 1, 2, 3, 30);
final l10n = AppLocalizationsEn();

void main() {
  test('Usage: cache split when known, effort and usage parse from a job', () {
    JobUsage usage(int? written, {double? cost = 0.42}) => JobUsage(
      costUsd: cost,
      inputTokens: 9600,
      outputTokens: 3210,
      cacheTokens: 110400,
      cacheWriteTokens: written,
    );
    expect(
      usageText(l10n, usage(8000)),
      r'$0.42 · 120,000 tokens in (85% from cache, 8,000 written to cache), '
      '3,210 out',
    );
    expect(
      usageText(l10n, usage(null, cost: null)),
      '120,000 tokens in, 3,210 out',
    );
    final parsed = job({
      'effort': 'low',
      'usage': {
        'costUsd': 1,
        'inputTokens': 2,
        'outputTokens': 3,
        'cacheTokens': 4,
      },
    });
    expect(parsed.effort, 'low');
    expect(parsed.usage?.cacheWriteTokens, isNull);
    expect(job({}).usage, isNull);
  });

  test('Status: change set replaces "Succeeded", closed takes precedence', () {
    expect(
      jobStatusDisplay(
        l10n,
        job({'changeSetStatus': 'conflict'}, status: 'succeeded'),
      ),
      (label: 'Conflict', tone: Tone.danger),
    );
    expect(
      jobStatusDisplay(
        l10n,
        job({'changeSetStatus': 'merged'}, status: 'succeeded'),
      ),
      (label: 'Merged', tone: Tone.success),
    );
    expect(
      jobStatusDisplay(
        l10n,
        job({'changeSetStatus': 'open'}, status: 'succeeded'),
      ),
      (label: 'Succeeded', tone: Tone.success),
    );
    expect(
      jobStatusDisplay(
        l10n,
        job({
          'changeSetStatus': 'open',
          'pendingDecision': 'approval',
        }, status: 'succeeded'),
      ),
      (label: 'Waiting for approval', tone: Tone.purple),
    );
    expect(
      jobStatusDisplay(
        l10n,
        job({
          'changeSetStatus': 'conflict',
          'closedAt': timestamp,
        }, status: 'succeeded'),
      ).label,
      'Closed',
    );
    expect(
      jobStatusDisplay(
        l10n,
        job({'usageLimitUntil': timestamp}, status: 'queued'),
      ).label,
      'Waiting for usage',
    );
  });

  test('Number with attempt from the second run', () {
    expect(jobNumberLabel(l10n, job({})), '#142');
    expect(jobNumberLabel(l10n, job({'attempt': 2})), '#142 (attempt 2)');
  });

  test('Progress per status', () {
    expect(
      jobProgressText(l10n, job({'activity': 'Reading README.md'}), now),
      'Reading README.md',
    );
    expect(
      jobProgressText(l10n, job({}), now),
      'Code-Agent is getting up to speed',
    );
    expect(
      jobProgressText(l10n, job({'queueReason': null}, status: 'queued'), now),
      'Code-Agent received the message and is waiting for a free runner',
    );
    expect(
      jobProgressText(
        l10n,
        job({'queueReason': 'no runner free'}, status: 'queued'),
        now,
      ),
      'Waiting: no runner free',
    );
    expect(
      jobProgressText(l10n, job({}, status: 'waiting_for_input'), now),
      'Waiting for a reply in the thread',
    );
    expect(jobProgressText(l10n, job({}, status: 'succeeded'), now), isNull);
    final local = DateTime.utc(2026, 1, 2, 4, 5).toLocal();
    final hh = local.hour.toString().padLeft(2, '0');
    final mm = local.minute.toString().padLeft(2, '0');
    expect(
      jobProgressText(
        l10n,
        job({'usageLimitUntil': '2026-01-02T04:05:00.000Z'}, status: 'queued'),
        local,
      ),
      'Resumes at $hh:$mm · Code-Agent is waiting for usage',
    );
  });

  test('Title: first line without Markdown, otherwise first sentence', () {
    expect(
      jobTitle(job({'instruction': '@code ## **Login** fix:\nDetails'})),
      'Login fix',
    );
    final long = 'Please fix the error when saving. ${'x' * 100}';
    expect(splitInstruction(long).title, 'Please fix the error when saving.');
  });
}
