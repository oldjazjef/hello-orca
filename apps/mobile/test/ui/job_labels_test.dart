import 'package:flutter_test/flutter_test.dart';
import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/ui/job_labels.dart';
import 'package:orca_mobile/src/ui/theme.dart';

import '../support/fixtures.dart';

Job job(Map<String, Object?> changes, {String status = 'running'}) =>
    Job.fromJson({...jobJson(status: status), ...changes});

final DateTime now = DateTime.utc(2026, 1, 2, 3, 30);

void main() {
  test('Status: Change Set ersetzt «Erfolgreich», geschlossen geht vor', () {
    expect(
      jobStatusDisplay(
        job({'changeSetStatus': 'conflict'}, status: 'succeeded'),
      ),
      (label: 'Konflikt', tone: Tone.danger),
    );
    expect(
      jobStatusDisplay(job({'changeSetStatus': 'merged'}, status: 'succeeded')),
      (label: 'Gemergt', tone: Tone.success),
    );
    expect(
      jobStatusDisplay(job({'changeSetStatus': 'open'}, status: 'succeeded')),
      (label: 'Erfolgreich', tone: Tone.success),
    );
    expect(
      jobStatusDisplay(
        job({
          'changeSetStatus': 'conflict',
          'closedAt': timestamp,
        }, status: 'succeeded'),
      ).label,
      'Geschlossen',
    );
    expect(
      jobStatusDisplay(job({'usageLimitUntil': timestamp}, status: 'queued'))
          .label,
      'Wartet auf Nutzungsvolumen',
    );
  });

  test('Nummer mit Versuch ab dem zweiten Lauf', () {
    expect(jobNumberLabel(job({})), '#142');
    expect(jobNumberLabel(job({'attempt': 2})), '#142 (Versuch 2)');
  });

  test('Fortschritt je Status', () {
    expect(
      jobProgressText(job({'activity': 'Liest README.md'}), now),
      'Liest README.md',
    );
    expect(jobProgressText(job({}), now), 'Code-Agent liest sich ein');
    expect(
      jobProgressText(job({'queueReason': null}, status: 'queued'), now),
      'Code-Agent hat die Nachricht erhalten und wartet auf einen freien Runner',
    );
    expect(
      jobProgressText(
        job({'queueReason': 'kein Runner frei'}, status: 'queued'),
        now,
      ),
      'Wartet: kein Runner frei',
    );
    expect(
      jobProgressText(job({}, status: 'waiting_for_input'), now),
      'Wartet auf eine Antwort im Thread',
    );
    expect(jobProgressText(job({}, status: 'succeeded'), now), isNull);
    final local = DateTime.utc(2026, 1, 2, 4, 5).toLocal();
    final hh = local.hour.toString().padLeft(2, '0');
    final mm = local.minute.toString().padLeft(2, '0');
    expect(
      jobProgressText(
        job({'usageLimitUntil': '2026-01-02T04:05:00.000Z'}, status: 'queued'),
        local,
      ),
      'Weiter um $hh:$mm · Code-Agent wartet auf Nutzungsvolumen',
    );
  });

  test('Titel: erste Zeile ohne Markdown, sonst erster Satz', () {
    expect(
      jobTitle(job({'instruction': '@code ## **Login** reparieren:\nDetails'})),
      'Login reparieren',
    );
    final long = 'Bitte den Fehler beim Speichern beheben. ${'x' * 100}';
    expect(
      splitInstruction(long).title,
      'Bitte den Fehler beim Speichern beheben.',
    );
  });
}
