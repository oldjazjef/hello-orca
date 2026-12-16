import 'package:orca_mobile/src/api/models/jobs.dart';
import 'package:orca_mobile/src/api/models/plans.dart';
import 'package:orca_mobile/src/ui/theme.dart';

/// Texte und Farben für Jobs, Change Sets und Pläne (wie `job-labels.ts` der Webapp).
String jobStatusLabel(JobStatus status) => switch (status) {
  JobStatus.queued => 'In der Warteschlange',
  JobStatus.assigned => 'Zugewiesen',
  JobStatus.running => 'Läuft',
  JobStatus.waitingForInput => 'Wartet auf Antwort',
  JobStatus.succeeded => 'Erfolgreich',
  JobStatus.failed => 'Fehlgeschlagen',
  JobStatus.cancelled => 'Abgebrochen',
};

Tone jobStatusTone(JobStatus status) => switch (status) {
  JobStatus.queued || JobStatus.cancelled => Tone.neutral,
  JobStatus.assigned || JobStatus.running => Tone.warning,
  JobStatus.waitingForInput => Tone.purple,
  JobStatus.succeeded => Tone.success,
  JobStatus.failed => Tone.danger,
};

/// Was die Statusanzeige eines Jobs zeigt: Text und Farbe.
typedef JobStatusDisplay = ({String label, Tone tone});

/// Statusanzeige eines Jobs für Menschen (wie `jobStatusDisplay` der Webapp). Ein erfolgreicher Lauf ist erst
/// erledigt, wenn seine Änderungen ankommen: Konflikt oder gescheiterter Merge ersetzen «Erfolgreich».
JobStatusDisplay jobStatusDisplay(Job job) {
  if (job.closedAt != null) {
    return (label: 'Geschlossen', tone: Tone.neutral);
  }
  if (job.status == JobStatus.queued && job.usageLimitUntil != null) {
    return (label: 'Wartet auf Nutzungsvolumen', tone: Tone.warning);
  }
  final changeSet = job.changeSetStatus;
  if (job.status == JobStatus.succeeded && changeSet != null) {
    final JobStatusDisplay? display = switch (changeSet) {
      ChangeSetStatus.conflict => (label: 'Konflikt', tone: Tone.danger),
      ChangeSetStatus.failed => (
        label: 'Merge fehlgeschlagen',
        tone: Tone.danger,
      ),
      ChangeSetStatus.closed => (label: 'PR geschlossen', tone: Tone.neutral),
      ChangeSetStatus.partiallyMerged => (
        label: 'Teilweise gemergt',
        tone: Tone.warning,
      ),
      ChangeSetStatus.approved ||
      ChangeSetStatus.merging => (label: 'Wird gemergt', tone: Tone.warning),
      ChangeSetStatus.merged => (label: 'Gemergt', tone: Tone.success),
      ChangeSetStatus.open => null,
    };
    if (display != null) {
      return display;
    }
  }
  return (label: jobStatusLabel(job.status), tone: jobStatusTone(job.status));
}

/// Nummer des Jobs, ab dem zweiten Versuch mit Versuch: `#142` bzw. `#142 (Versuch 2)`.
String jobNumberLabel(Job job) => job.attempt > 1
    ? '#${job.number} (Versuch ${job.attempt})'
    : '#${job.number}';

String _two(int value) => value.toString().padLeft(2, '0');

/// Wann ein Job, der auf Nutzungsvolumen wartet, weiterläuft, in Ortszeit: «Weiter um 15:04», an einem anderen Tag
/// «Weiter am 9.12. um 15:04». `null`, wenn der Job nicht auf Nutzungsvolumen wartet.
String? usageLimitText(Job job, DateTime now) {
  final until = job.usageLimitUntil?.toLocal();
  if (until == null) {
    return null;
  }
  final local = now.toLocal();
  final time = '${_two(until.hour)}:${_two(until.minute)}';
  final sameDay =
      until.year == local.year &&
      until.month == local.month &&
      until.day == local.day;
  return sameDay
      ? 'Weiter um $time'
      : 'Weiter am ${until.day}.${until.month}. um $time';
}

/// Was die Job-Karte unter dem Titel zeigt, solange der Job läuft: wo die Arbeit steht und woran der Agent gerade
/// arbeitet. `null` für abgeschlossene Jobs.
String? jobProgressText(Job job, DateTime now) {
  switch (job.status) {
    case JobStatus.queued:
      final resume = usageLimitText(job, now);
      if (resume != null) {
        return '$resume · ${job.agentName} wartet auf Nutzungsvolumen';
      }
      final reason = job.queueReason;
      if (reason == null) {
        return '${job.agentName} hat die Nachricht erhalten und wartet auf einen freien Runner';
      }
      return reason.startsWith('Wartet') ? reason : 'Wartet: $reason';
    case JobStatus.assigned:
      final host = job.hostName;
      return host == null
          ? '${job.agentName} startet'
          : '${job.agentName} startet auf $host';
    case JobStatus.running:
      return job.activity ?? '${job.agentName} liest sich ein';
    case JobStatus.waitingForInput:
      return 'Wartet auf eine Antwort im Thread';
    case JobStatus.succeeded || JobStatus.failed || JobStatus.cancelled:
      return null;
  }
}

/// Titel und Rest eines Auftrags (wie `splitInstruction` der Webapp): die erste Zeile ohne Markdown-Zeichen, wenn
/// sie kurz genug ist, sonst ihr erster Satz (notfalls gekürzt) und der ganze Text als Rest.
({String title, String rest}) splitInstruction(
  String instruction, {
  int maxTitle = 90,
}) {
  final text = instruction.replaceAll(RegExp(r'\r\n?'), '\n').trim();
  final newline = text.indexOf('\n');
  final firstLine = (newline == -1 ? text : text.substring(0, newline))
      .replaceFirst(RegExp(r'^#+\s*'), '')
      .replaceAll(RegExp(r'\*\*|__|`'), '')
      .replaceFirst(RegExp(r':$'), '')
      .trim();
  if (firstLine.length <= maxTitle) {
    return (
      title: firstLine,
      rest: newline == -1 ? '' : text.substring(newline + 1).trim(),
    );
  }
  final sentence =
      RegExp(r'^(.+?[.!?])(\s|$)').firstMatch(firstLine)?.group(1) ?? firstLine;
  final title = sentence.length <= maxTitle
      ? sentence
      : '${sentence.substring(0, maxTitle - 1).trimRight()}…';
  return (title: title, rest: text);
}

final RegExp _leadingMentions = RegExp(r'^(\s*@[a-zA-Z0-9-]+)+\s*');

/// Kurzer Titel eines Jobs: die erste Zeile des Auftrags ohne führende @mentions, höchstens 70 Zeichen.
String jobTitle(Job job) {
  final text = job.instruction.trim().replaceFirst(_leadingMentions, '');
  return splitInstruction(
    text.isEmpty ? job.instruction : text,
    maxTitle: 70,
  ).title;
}

/// Laufzeit als «4 Min.» oder «1 Std. 5 Min.»; `null`, solange der Job nicht gestartet ist.
String? jobDuration(Job job, DateTime now) {
  final started = job.startedAt;
  if (started == null) {
    return null;
  }
  final end = job.finishedAt ?? now;
  final minutes = end.difference(started).inMinutes;
  if (minutes < 1) {
    return '< 1 Min.';
  }
  if (minutes < 60) {
    return '$minutes Min.';
  }
  final rest = minutes % 60;
  final hours = minutes ~/ 60;
  return rest == 0 ? '$hours Std.' : '$hours Std. $rest Min.';
}

String changeSetLabel(ChangeSetStatus status) => switch (status) {
  ChangeSetStatus.open => 'Wartet auf Freigabe',
  ChangeSetStatus.approved => 'Freigegeben',
  ChangeSetStatus.merging => 'Wird gemergt',
  ChangeSetStatus.merged => 'Gemergt',
  ChangeSetStatus.partiallyMerged => 'Teilweise gemergt',
  ChangeSetStatus.conflict => 'Konflikt',
  ChangeSetStatus.failed => 'Merge fehlgeschlagen',
  ChangeSetStatus.closed => 'Geschlossen',
};

Tone changeSetTone(ChangeSetStatus status) => switch (status) {
  ChangeSetStatus.open => Tone.purple,
  ChangeSetStatus.approved || ChangeSetStatus.merging => Tone.warning,
  ChangeSetStatus.merged => Tone.success,
  ChangeSetStatus.partiallyMerged ||
  ChangeSetStatus.conflict ||
  ChangeSetStatus.failed => Tone.danger,
  ChangeSetStatus.closed => Tone.neutral,
};

/// Zeile eines Repositories im Change Set: Commits und ob gepusht.
String repositoryNote(JobRepository repository) {
  if (repository.commitCount == 0) {
    return repository.error == null ? 'keine Änderungen' : '';
  }
  final commits = repository.commitCount == 1
      ? '1 Commit'
      : '${repository.commitCount} Commits';
  return repository.pushed ? commits : '$commits, nicht gepusht';
}

String planStatusLabel(PlanStatus status) => switch (status) {
  PlanStatus.proposed => 'Wartet auf Freigabe',
  PlanStatus.approved => 'Freigegeben',
  PlanStatus.rejected => 'Abgelehnt',
  PlanStatus.executing => 'Läuft',
  PlanStatus.done => 'Abgeschlossen',
  PlanStatus.failed => 'Fehlgeschlagen',
};

Tone planStatusTone(PlanStatus status) => switch (status) {
  PlanStatus.proposed => Tone.purple,
  PlanStatus.approved || PlanStatus.executing => Tone.warning,
  PlanStatus.done => Tone.success,
  PlanStatus.rejected => Tone.neutral,
  PlanStatus.failed => Tone.danger,
};

/// Stand einer Teilaufgabe im Plan.
String planTaskStatus(PlanTaskView task) {
  final status = task.jobStatus;
  if (status == null) {
    return 'Noch nicht gestartet';
  }
  final number = task.jobNumber == null ? '' : '#${task.jobNumber} · ';
  return '$number${jobStatusLabel(status)}';
}
